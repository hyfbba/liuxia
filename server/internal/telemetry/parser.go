package telemetry

import (
	"crypto/sha256"
	"encoding/hex"
	"regexp"
	"strings"
)

type StackFrame struct {
	Raw        string `json:"raw"`
	IsAppFrame bool   `json:"isAppFrame"`
}

type ParsedDiagnosis struct {
	Severity           string       `json:"severity"`
	Category           string       `json:"category"`
	ExceptionClass     string       `json:"exceptionClass"`
	RootCauseFrame     string       `json:"rootCauseFrame"`
	Fingerprint        string       `json:"fingerprint"`
	DiagnosisSummary   string       `json:"diagnosisSummary"`
	SuggestedFix       string       `json:"suggestedFix"`
	RecommendCloudRule bool         `json:"recommendCloudRule"`
	HighlightedFrames  []StackFrame `json:"highlightedFrames"`
}

var (
	reAtFrame    = regexp.MustCompile(`^\s*at\s+([A-Za-z0-9_.$<>]+)\(([^)]+)\)`)
	reException  = regexp.MustCompile(`^(?:Caused by:\s*)?([A-Za-z0-9_.$]+(?:Exception|Error|Throwable))(?::\s*(.*))?`)
	reLineDigits = regexp.MustCompile(`:\d+\)`)
	reOOMWord    = regexp.MustCompile(`\boom\b`)
)

// AnalyzeDiagnostic deterministically parses an Android/Web/Go crash stack trace or runtime log
// into actionable Chinese root-cause diagnosis, highlighted app frames, fix hints, and a stable
// clustering fingerprint.
func AnalyzeDiagnostic(module, errorType, stackTrace, userNote string) ParsedDiagnosis {
	combined := strings.Join([]string{module, errorType, stackTrace, userNote}, "\n")
	lower := strings.ToLower(combined)

	lines := strings.Split(strings.ReplaceAll(stackTrace, "\r\n", "\n"), "\n")
	var deepestException string
	var deepestMessage string
	var firstAppFrame string
	var firstAnyFrame string
	frames := make([]StackFrame, 0, 24)

	for _, rawLine := range lines {
		trimmed := strings.TrimSpace(rawLine)
		if trimmed == "" {
			continue
		}
		if m := reAtFrame.FindStringSubmatch(trimmed); len(m) >= 3 {
			methodFull := m[1]
			loc := m[2]
			isApp := strings.Contains(methodFull, "com.liuxia.")
			frameLabel := compactFrame(methodFull, loc)
			if isApp && firstAppFrame == "" {
				firstAppFrame = frameLabel
			}
			if firstAnyFrame == "" {
				firstAnyFrame = frameLabel
			}
			if len(frames) < 28 {
				frames = append(frames, StackFrame{
					Raw:        trimmed,
					IsAppFrame: isApp,
				})
			}
			continue
		}
		if m := reException.FindStringSubmatch(trimmed); len(m) >= 2 {
			deepestException = m[1]
			if len(m) >= 3 {
				deepestMessage = strings.TrimSpace(m[2])
			}
		}
	}

	if deepestException == "" {
		deepestException = strings.TrimSpace(errorType)
	}
	if deepestException == "" {
		deepestException = "RuntimeDiagnostic"
	}
	rootFrame := firstAppFrame
	if rootFrame == "" {
		rootFrame = firstAnyFrame
	}
	if rootFrame == "" {
		rootFrame = strings.TrimSpace(module)
	}
	if rootFrame == "" {
		rootFrame = "客户端运行日志"
	}

	d := ParsedDiagnosis{
		Severity:          "error",
		Category:          "其他运行异常",
		ExceptionClass:    shortClassName(deepestException),
		RootCauseFrame:    rootFrame,
		HighlightedFrames: frames,
	}

	switch {
	case containsAny(lower, "outofmemoryerror", "outofmemory", "failed to allocate") || reOOMWord.MatchString(lower):
		d.Severity = "fatal"
		d.Category = "内存溢出 OOM"
		d.DiagnosisSummary = "大图解码、视频封面提取或文档渲染超出应用堆内存上限，导致进程被系统回收。"
		d.SuggestedFix = "调低 Bitmap 采样上限（inSampleSize），确认处理完成后立即释放中间图，并检查大文件是否改用流式分块读写。"

	case containsAny(lower, "foregroundservicestartnotallowed", "missingforegroundservicetype", "cannot start foreground service"):
		d.Severity = "fatal"
		d.Category = "前台服务与通知限制"
		d.DiagnosisSummary = "Android 14/15/16 系统拦截了前台服务拉起，或缺少 dataSync 服务类型声明/通知权限。"
		d.SuggestedFix = "仅在前台发起传输时使用 ServiceCompat.startForeground(..., FOREGROUND_SERVICE_TYPE_DATA_SYNC)，并限制进度通知刷新频率。"

	case containsAny(lower, "nosuchmethoderror", "noclassdeffounderror", "classnotfoundexception", "verifyerror", "abstractmethoderror"):
		d.Severity = "fatal"
		d.Category = "依赖兼容与混淆裁切"
		d.DiagnosisSummary = "R8 代码混淆误裁了反射类，或 Compose/Kotlin/第三方库版本二进制不兼容。"
		d.SuggestedFix = "核对 android/app/proguard-rules.pro 的 keep 规则，检查 gradle/libs.versions.toml 中 Compose BOM 与 Kotlin 版本是否对齐。"

	case containsAny(lower, "backdrop", "rendereffect", "runtimeshader", "agsl", "liquidglass"):
		d.Severity = "error"
		d.Category = "液态玻璃与图形渲染"
		d.DiagnosisSummary = "当前设备 ROM 的 GPU/AGSL 着色器管线在渲染液态玻璃折射效果时出现异常。"
		d.SuggestedFix = "建议引导该机型在「我的 → 外观与液态玻璃」开启节能模式，或在「机型云控」中为该品牌/系统版本下发降级规则。"
		d.RecommendCloudRule = true

	case containsAny(lower, "mediacodec", "exportexception", "transformer", "hevc", "video/hevc", "codec", "muxer"):
		d.Severity = "error"
		d.Category = "音视频硬件编解码"
		d.DiagnosisSummary = "当前机型的硬件编解码器（Media3/MediaCodec）拒绝了目标视频分辨率、码率或 HEVC 编码配置。"
		d.SuggestedFix = "推荐直接点击下方「一键下发机型云控规则」，为该机型禁用 HEVC 硬件编码并限制最高输出为 1080p。"
		d.RecommendCloudRule = true

	case containsAny(lower, "webrtc", "ice_failed", "peerconnection", "datachannel", "sdp", "stun", "局域网", "连不上"):
		d.Severity = "warn"
		d.Category = "局域网直连与 WebRTC"
		d.DiagnosisSummary = "局域网点对点 ICE 候选协商未打通，常见于路由器开启 AP 隔离、设备分处不同频段/VLAN 或开启了 VPN 代理。"
		d.SuggestedFix = "请确认手机与电脑连接同一 Wi-Fi 且关闭代理软件；如路由器强制隔离，请直接使用手机端「纯内网双向传」或手动临时启用加密转发。"

	case containsAny(lower, "securityexception", "permission denied", "eacces", "read_media", "camera", "documentfile"):
		d.Severity = "warn"
		d.Category = "系统权限与存储访问"
		d.DiagnosisSummary = "缺少相机、媒体读取权限，或所选 SAF 自定义目录授权已失效。"
		d.SuggestedFix = "检查运行时权限请求回调；若接收目录写入失败，请提示用户重新在「我的 → 默认接收目录」授权目标文件夹。"

	case containsAny(lower, "sslhandshakeexception", "certpathvalidator", "sockettimeoutexception", "unknownhostexception", "connectexception", "websocket"):
		d.Severity = "warn"
		d.Category = "网络连通与 TLS 证书"
		d.DiagnosisSummary = "客户端与信令/更新服务器建连超时、DNS 解析失败或 HTTPS 证书链校验异常。"
		d.SuggestedFix = "检查设备时间与网络代理，核实服务器 Nginx HTTPS 证书链完整及 WebSocket 升级头配置正常。"

	case containsAny(lower, "anr", "input dispatching timed out", "卡顿", "冻屏", "掉帧"):
		d.Severity = "error"
		d.Category = "主线程卡顿与流畅度"
		d.DiagnosisSummary = "主线程在 UI 渲染期间发生了阻塞或高频重组，导致响应超时或掉帧。"
		d.SuggestedFix = "确认所有磁盘读写、哈希与图像处理均运行在 Dispatchers.IO/Default，并在动画和传输进度更新中节流（>=120ms）。"

	case containsAny(lower, "nullpointerexception", "illegalstateexception", "illegalargumentexception", "indexoutofboundsexception", "classcastexception"):
		d.Severity = "fatal"
		d.Category = "代码状态与空值异常"
		d.DiagnosisSummary = buildDetailSummary("运行期出现未捕获的 "+d.ExceptionClass+" 状态/空值异常", deepestMessage)
		d.SuggestedFix = "直接定位到下方高亮的业务代码帧（" + d.RootCauseFrame + "），补充空值防护、并发状态校验并新增回归单元测试。"

	case containsAny(lower, "pdf", "pddocument", "invalidpassword", "zip", "lxvault", "aeadbadtag"):
		d.Severity = "warn"
		d.Category = "文档处理与加解密"
		d.DiagnosisSummary = "文档解析、安全解压或流匣加密箱校验未通过（常见于口令错误、原文件损坏或触发压缩炸弹安全拦截）。"
		d.SuggestedFix = "核对文件是否完整及加解密口令是否正确；如确认正常文件被误拦，请检查 SafeZipManager 与 PdfEngine 边界条件。"

	case strings.EqualFold(strings.TrimSpace(errorType), "USER_FEEDBACK") || strings.EqualFold(strings.TrimSpace(module), "feedback"):
		d.Severity = "info"
		d.Category = "用户主动反馈日志"
		d.DiagnosisSummary = buildDetailSummary("用户主动提交了带运行轨迹的现场诊断包", strings.TrimSpace(userNote))
		d.SuggestedFix = "结合下方时间线运行日志与设备环境信息复现排查，处理完成后可标记状态并记录备注。"

	default:
		if strings.Contains(lower, "fatal") || strings.Contains(lower, "crash") || strings.Contains(lower, "uncaught") {
			d.Severity = "fatal"
		}
		d.DiagnosisSummary = buildDetailSummary("检测到客户端异常（"+d.ExceptionClass+"）", deepestMessage)
		d.SuggestedFix = "优先查看下方高亮的 com.liuxia.* 调用帧与用户附言，确认涉及机型与版本号，必要时通过云控规则临时止血。"
	}

	// Build stable clustering fingerprint (strip fluctuating line numbers for grouping when needed, keep class+method)
	normFrame := reLineDigits.ReplaceAllString(d.RootCauseFrame, ")")
	fpInput := strings.ToLower(d.Category + "|" + d.ExceptionClass + "|" + normFrame)
	sum := sha256.Sum256([]byte(fpInput))
	d.Fingerprint = hex.EncodeToString(sum[:6]) // 12-char compact hex fingerprint
	return d
}

func buildDetailSummary(prefix, detail string) string {
	detail = strings.TrimSpace(detail)
	if detail == "" {
		return prefix + "。"
	}
	if len([]rune(detail)) > 110 {
		detail = string([]rune(detail)[:110]) + "…"
	}
	return prefix + "：" + detail
}

func shortClassName(fqcn string) string {
	idx := strings.LastIndex(fqcn, ".")
	if idx >= 0 && idx+1 < len(fqcn) {
		return fqcn[idx+1:]
	}
	return fqcn
}

func compactFrame(methodFull, loc string) string {
	parts := strings.Split(methodFull, ".")
	if len(parts) >= 2 {
		return parts[len(parts)-2] + "." + parts[len(parts)-1] + "(" + loc + ")"
	}
	return methodFull + "(" + loc + ")"
}

func containsAny(haystack string, needles ...string) bool {
	for _, n := range needles {
		if strings.Contains(haystack, n) {
			return true
		}
	}
	return false
}
