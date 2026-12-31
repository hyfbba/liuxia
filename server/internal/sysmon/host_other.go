//go:build !linux

package sysmon

import "runtime"

func (m *Monitor) collectHostOS() HostMetrics {
	return HostMetrics{
		OS:        runtime.GOOS,
		Arch:      runtime.GOARCH,
		CPUCores:  runtime.NumCPU(),
		Supported: false,
	}
}

func (m *Monitor) sampleCPUPercent() (float64, bool) {
	return 0, false
}
