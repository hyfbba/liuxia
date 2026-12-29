use crate::net::discovery::DISCOVERY_UDP_PORT;
use crate::net::nic::{enumerate_physical_lan_nics, LanNic, NicKind};
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::process::Command;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

pub const FIREWALL_RULE_TCP_NAME: &str = "LiuXia Desktop LAN TCP";
pub const FIREWALL_RULE_UDP_NAME: &str = "LiuXia Desktop LAN UDP";

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FirewallStatus {
    pub profile: String,
    pub rule_installed: bool,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LanDiagnosticsReport {
    pub nics: Vec<LanNic>,
    pub tcp_port: u16,
    pub udp_port: u16,
    pub firewall: FirewallStatus,
    pub tips: Vec<String>,
}

pub fn parse_firewall_rule_output(stdout: &str) -> bool {
    let lower = stdout.to_ascii_lowercase();
    if lower.contains("no rules match") || stdout.contains("没有与指定标准相匹配的规则") {
        return false;
    }
    let mut has_name = false;
    let mut enabled_yes = false;
    for raw_line in stdout.lines() {
        let line = raw_line.trim();
        if line.contains("LiuXia Desktop LAN") {
            has_name = true;
        }
        if let Some((key, val)) = line.split_once(':').or_else(|| line.split_once('：')) {
            let k = key.trim().to_ascii_lowercase();
            let v = val.trim().to_ascii_lowercase();
            if k == "enabled" || k == "已启用" {
                enabled_yes = v == "yes" || v == "是";
            }
        }
    }
    has_name && enabled_yes
}

pub fn build_firewall_netsh_args(exe_path: &Path, tcp_port: u16) -> String {
    let exe_str = exe_path.to_string_lossy().replace('"', "");
    format!(
        "advfirewall firewall delete rule name=\"{FIREWALL_RULE_TCP_NAME}\"\n\
         advfirewall firewall delete rule name=\"{FIREWALL_RULE_UDP_NAME}\"\n\
         advfirewall firewall add rule name=\"{FIREWALL_RULE_TCP_NAME}\" dir=in action=allow protocol=TCP localport={tcp_port} remoteip=localsubnet program=\"{exe_str}\" enable=yes\n\
         advfirewall firewall add rule name=\"{FIREWALL_RULE_UDP_NAME}\" dir=in action=allow protocol=UDP localport={DISCOVERY_UDP_PORT} remoteip=localsubnet program=\"{exe_str}\" enable=yes\n"
    )
}

fn run_netsh_readonly(args: &[&str]) -> String {
    // Force UTF-8 codepage on zh-CN Windows so localized netsh output never garbles CP936 GBK bytes.
    #[cfg(windows)]
    let out_res = {
        let mut cmd = Command::new("cmd.exe");
        let joined = args
            .iter()
            .map(|a| {
                if a.contains(' ') {
                    format!("\"{a}\"")
                } else {
                    (*a).to_string()
                }
            })
            .collect::<Vec<_>>()
            .join(" ");
        cmd.args(["/C", &format!("chcp 65001 >nul && netsh {joined}")]);
        cmd.creation_flags(CREATE_NO_WINDOW);
        cmd.output()
    };
    #[cfg(not(windows))]
    let out_res = Command::new("netsh").args(args).output();

    match out_res {
        Ok(out) => {
            let mut text = String::from_utf8_lossy(&out.stdout).into_owned();
            if text.trim().is_empty() {
                text = String::from_utf8_lossy(&out.stderr).into_owned();
            }
            text
        }
        Err(_) => String::new(),
    }
}

fn inspect_firewall() -> FirewallStatus {
    let tcp_out = run_netsh_readonly(&[
        "advfirewall",
        "firewall",
        "show",
        "rule",
        &format!("name={FIREWALL_RULE_TCP_NAME}"),
    ]);
    let udp_out = run_netsh_readonly(&[
        "advfirewall",
        "firewall",
        "show",
        "rule",
        &format!("name={FIREWALL_RULE_UDP_NAME}"),
    ]);
    let legacy_out = run_netsh_readonly(&[
        "advfirewall",
        "firewall",
        "show",
        "rule",
        "name=LiuXia Desktop LAN",
    ]);
    let rule_installed = (parse_firewall_rule_output(&tcp_out)
        && parse_firewall_rule_output(&udp_out))
        || parse_firewall_rule_output(&legacy_out);

    let profile_out = run_netsh_readonly(&["advfirewall", "show", "currentprofile", "state"]);
    let profile = if profile_out.contains("公用") || profile_out.to_ascii_lowercase().contains("public") {
        "公用网络".to_string()
    } else if profile_out.contains("专用") || profile_out.to_ascii_lowercase().contains("private") {
        "专用网络".to_string()
    } else if profile_out.contains("域") || profile_out.to_ascii_lowercase().contains("domain") {
        "域网络".to_string()
    } else {
        "Windows 防火墙".to_string()
    };

    let detail = if rule_installed {
        "已放行本地局域网子网入站规则（仅限内网，不暴露公网）".to_string()
    } else {
        "未添加本机入站放行规则；电脑主动连接手机不受影响，如需手机主动连电脑可点击一键放行".to_string()
    };

    FirewallStatus {
        profile,
        rule_installed,
        detail,
    }
}

pub fn run_lan_diagnostics(tcp_port: u16) -> LanDiagnosticsReport {
    let nics = enumerate_physical_lan_nics();
    let firewall = inspect_firewall();
    let mut tips = Vec::new();

    if nics.is_empty() {
        tips.push("未检测到有效的物理局域网网卡（已自动排除 Clash/WSL/VMware 虚拟网卡），请确认已接入路由器 Wi-Fi 或网线。".to_string());
    } else {
        let best = &nics[0];
        let kind_label = match best.kind {
            NicKind::Ethernet => "有线以太网",
            NicKind::Wifi => "无线 Wi-Fi",
            NicKind::Other => "局域网适配器",
        };
        if best.link_speed_mbps >= 1000 {
            tips.push(format!(
                "首选通道为 {}（{}，{} Mbps），具备千兆满速直连条件。",
                best.name, kind_label, best.link_speed_mbps
            ));
        } else if best.link_speed_mbps > 0 {
            tips.push(format!(
                "当前主网卡 {} 协商速率为 {} Mbps，建议改接千兆网线或 5 GHz Wi-Fi 以获得更高速度。",
                best.name, best.link_speed_mbps
            ));
        } else {
            tips.push(format!("已选定物理内网网卡 {}（{}）。", best.name, best.ip));
        }
    }

    if !firewall.rule_installed {
        tips.push("建议保持电脑主动出站直连手机；若需两台电脑互连或手机扫码连电脑，可点击下方「一键添加局域网放行规则」。".to_string());
    } else {
        tips.push("局域网防火墙规则正常，仅对本地子网放行 TCP 45881 与 UDP 45880。".to_string());
    }

    LanDiagnosticsReport {
        nics,
        tcp_port,
        udp_port: DISCOVERY_UDP_PORT,
        firewall,
        tips,
    }
}

pub fn request_add_firewall_rule_elevated(exe_path: &Path, tcp_port: u16) -> Result<(), String> {
    let path_str = exe_path.to_string_lossy();
    if path_str.contains('"') || path_str.contains('\n') || path_str.contains('\r') {
        return Err("程序路径包含非法字符，已拒绝写入防火墙规则".to_string());
    }
    let script_body = build_firewall_netsh_args(exe_path, tcp_port);
    let script_path = std::env::temp_dir().join(format!(
        "liuxia-fw-{}.nsh",
        uuid::Uuid::new_v4().simple()
    ));
    std::fs::write(&script_path, script_body.as_bytes())
        .map_err(|err| format!("生成防火墙配置脚本失败：{err}"))?;

    #[cfg(windows)]
    {
        use std::ffi::OsStr;
        use std::os::windows::ffi::OsStrExt;
        use std::ptr;
        use windows_sys::Win32::UI::Shell::ShellExecuteW;
        use windows_sys::Win32::UI::WindowsAndMessaging::SW_HIDE;

        fn wide(s: &str) -> Vec<u16> {
            OsStr::new(s).encode_wide().chain(Some(0)).collect()
        }

        let verb = wide("runas");
        let file = wide("netsh.exe");
        let params = wide(&format!("-f \"{}\"", script_path.to_string_lossy()));
        let rc = unsafe {
            ShellExecuteW(
                ptr::null_mut(),
                verb.as_ptr(),
                file.as_ptr(),
                params.as_ptr(),
                ptr::null(),
                SW_HIDE,
            ) as isize
        };
        if rc <= 32 {
            let _ = std::fs::remove_file(&script_path);
            return Err("未获得管理员授权或拉起防火墙配置失败".to_string());
        }
        // Clean up temporary tiny netsh script after netsh completes in background.
        let cleanup_path = script_path.clone();
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_secs(15));
            let _ = std::fs::remove_file(&cleanup_path);
        });
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = std::fs::remove_file(&script_path);
        Err("当前系统不支持 Windows 防火墙配置".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_diagnostics_report_and_firewall_args_scoped_to_localsubnet() {
        assert!(parse_firewall_rule_output(
            "Rule Name: LiuXia Desktop LAN TCP\r\nEnabled: Yes"
        ));
        assert!(parse_firewall_rule_output(
            "规则名称: LiuXia Desktop LAN TCP\r\n已启用: 是"
        ));
        assert!(!parse_firewall_rule_output(
            "No rules match the specified criteria."
        ));
        assert!(!parse_firewall_rule_output(
            "规则名称: LiuXia Desktop LAN TCP\r\n已启用: 否\r\n边缘遍历: 是"
        ));

        let args = build_firewall_netsh_args(Path::new(r"C:\Apps\LiuXia\liuxia-desktop.exe"), 45881);
        assert!(args.contains("remoteip=localsubnet"));
        assert!(args.contains("45881"));
        assert!(args.contains("45880"));
        assert!(args.contains(r"C:\Apps\LiuXia\liuxia-desktop.exe"));

        let report = run_lan_diagnostics(45881);
        assert_eq!(report.tcp_port, 45881);
        assert_eq!(report.udp_port, 45880);
        assert!(!report.firewall.profile.is_empty());
        assert!(!report.tips.is_empty());
    }
}
