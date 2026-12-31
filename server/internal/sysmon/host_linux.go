//go:build linux

package sysmon

import (
	"bufio"
	"os"
	"runtime"
	"strconv"
	"strings"
	"syscall"
)

func (m *Monitor) collectHostOS() HostMetrics {
	out := HostMetrics{
		OS:        runtime.GOOS,
		Arch:      runtime.GOARCH,
		CPUCores:  runtime.NumCPU(),
		Supported: true,
	}

	if pct, ok := m.sampleCPUPercent(); ok {
		out.CPUPercent = round2(pct)
	}

	// /proc/loadavg -> "0.12 0.18 0.15 ..."
	if raw, err := os.ReadFile("/proc/loadavg"); err == nil {
		fields := strings.Fields(string(raw))
		if len(fields) >= 3 {
			out.Load1, _ = strconv.ParseFloat(fields[0], 64)
			out.Load5, _ = strconv.ParseFloat(fields[1], 64)
			out.Load15, _ = strconv.ParseFloat(fields[2], 64)
		}
	}

	// /proc/uptime -> "123456.78 234567.89"
	if raw, err := os.ReadFile("/proc/uptime"); err == nil {
		fields := strings.Fields(string(raw))
		if len(fields) >= 1 {
			if sec, err := strconv.ParseFloat(fields[0], 64); err == nil && sec > 0 {
				out.HostUptimeSec = int64(sec)
			}
		}
	}

	// /proc/meminfo
	if f, err := os.Open("/proc/meminfo"); err == nil {
		var memTotalKB, memAvailKB, memFreeKB, buffersKB, cachedKB uint64
		sc := bufio.NewScanner(f)
		for sc.Scan() {
			line := sc.Text()
			fields := strings.Fields(line)
			if len(fields) < 2 {
				continue
			}
			val, _ := strconv.ParseUint(fields[1], 10, 64)
			switch fields[0] {
			case "MemTotal:":
				memTotalKB = val
			case "MemAvailable:":
				memAvailKB = val
			case "MemFree:":
				memFreeKB = val
			case "Buffers:":
				buffersKB = val
			case "Cached:":
				cachedKB = val
			}
		}
		_ = f.Close()
		if memAvailKB == 0 && memFreeKB > 0 {
			memAvailKB = memFreeKB + buffersKB + cachedKB
		}
		if memTotalKB > 0 {
			out.MemTotalBytes = memTotalKB * 1024
			out.MemAvailBytes = memAvailKB * 1024
			if out.MemTotalBytes >= out.MemAvailBytes {
				out.MemUsedBytes = out.MemTotalBytes - out.MemAvailBytes
			}
			out.MemUsedPercent = round2(float64(out.MemUsedBytes) * 100 / float64(out.MemTotalBytes))
		}
	}

	// Root/data filesystem statfs
	diskPath := m.dataDir
	if strings.TrimSpace(diskPath) == "" {
		diskPath = "/"
	}
	var st syscall.Statfs_t
	if err := syscall.Statfs(diskPath, &st); err != nil {
		_ = syscall.Statfs("/", &st)
	}
	if st.Blocks > 0 && st.Bsize > 0 {
		bsize := uint64(st.Bsize)
		out.DiskTotalBytes = st.Blocks * bsize
		out.DiskAvailBytes = st.Bavail * bsize
		freeTotal := st.Bfree * bsize
		if out.DiskTotalBytes >= freeTotal {
			out.DiskUsedBytes = out.DiskTotalBytes - freeTotal
		}
		if out.DiskTotalBytes > 0 {
			out.DiskUsedPercent = round2(float64(out.DiskUsedBytes) * 100 / float64(out.DiskTotalBytes))
		}
	}

	return out
}

func (m *Monitor) sampleCPUPercent() (float64, bool) {
	raw, err := os.ReadFile("/proc/stat")
	if err != nil {
		return 0, false
	}
	firstLine, _, _ := strings.Cut(string(raw), "\n")
	fields := strings.Fields(firstLine)
	if len(fields) < 5 || fields[0] != "cpu" {
		return 0, false
	}
	var total, idle uint64
	for i := 1; i < len(fields); i++ {
		v, err := strconv.ParseUint(fields[i], 10, 64)
		if err != nil {
			continue
		}
		total += v
		if i == 4 || i == 5 { // idle + iowait
			idle += v
		}
	}

	m.cpuMu.Lock()
	defer m.cpuMu.Unlock()
	if m.prevTotalCPU == 0 || total <= m.prevTotalCPU {
		m.prevTotalCPU = total
		m.prevIdleCPU = idle
		return m.lastCPUPct, m.prevTotalCPU > 0
	}
	dt := total - m.prevTotalCPU
	di := idle - m.prevIdleCPU
	m.prevTotalCPU = total
	m.prevIdleCPU = idle
	if dt == 0 {
		return m.lastCPUPct, true
	}
	busy := float64(dt-di) * 100 / float64(dt)
	if busy < 0 {
		busy = 0
	}
	if busy > 100 {
		busy = 100
	}
	m.lastCPUPct = busy
	return busy, true
}
