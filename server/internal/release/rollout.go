package release

import (
	"crypto/sha256"
	"encoding/binary"
	"fmt"
	"strings"
)

type Release struct {
	ID             int64    `json:"id"`
	VersionName    string   `json:"versionName"`
	VersionCode    int      `json:"versionCode"`
	ABI            string   `json:"abi"`
	Channel        string   `json:"channel"`
	FilePath       string   `json:"-"`
	FileSize       int64    `json:"fileSize"`
	SHA256         string   `json:"sha256"`
	Changelog      string   `json:"changelog"`
	MinOSSDK       int      `json:"minOsSdk"`
	ForceUpdate    bool     `json:"forceUpdate"`
	RolloutPercent int      `json:"rolloutPercent"`
	TargetModels   []string `json:"targetModels"`
	Status         string   `json:"status"`
	DownloadCount  int64    `json:"downloadCount"`
	DownloadURL    string   `json:"downloadUrl,omitempty"`
	CreatedAt      string   `json:"createdAt"`
}

type CheckQuery struct {
	CurrentVersionCode int
	DeviceHash         string
	Model              string
	SDK                int
	Channel            string
	ABI                string
}

func BucketForDevice(deviceHash string, versionCode int) int {
	sum := sha256.Sum256([]byte(fmt.Sprintf("%s:%d", deviceHash, versionCode)))
	val := binary.BigEndian.Uint32(sum[:4])
	return int(val % 100)
}

func NormalizeABI(abi string) string {
	switch strings.ToLower(strings.TrimSpace(abi)) {
	case "arm64-v8a", "arm64":
		return "arm64-v8a"
	case "armeabi-v7a", "arm32":
		return "armeabi-v7a"
	case "universal":
		return "universal"
	default:
		return "arm64-v8a"
	}
}

func MatchUpdate(releases []Release, q CheckQuery) *Release {
	channel := strings.TrimSpace(q.Channel)
	if channel == "" {
		channel = "stable"
	}
	wantABI := NormalizeABI(q.ABI)

	var bestExact *Release
	var bestUniversal *Release

	for i := range releases {
		r := releases[i]
		if r.Status != "published" {
			continue
		}
		if r.Channel != channel {
			continue
		}
		if r.VersionCode <= q.CurrentVersionCode {
			continue
		}
		if q.SDK > 0 && r.MinOSSDK > q.SDK {
			continue
		}
		if !eligibleForRollout(r, q.DeviceHash, q.Model) {
			continue
		}

		if r.ABI == wantABI {
			if bestExact == nil || r.VersionCode > bestExact.VersionCode {
				cp := r
				bestExact = &cp
			}
		} else if r.ABI == "universal" {
			if bestUniversal == nil || r.VersionCode > bestUniversal.VersionCode {
				cp := r
				bestUniversal = &cp
			}
		}
	}

	if bestExact != nil && bestUniversal != nil {
		if bestUniversal.VersionCode > bestExact.VersionCode {
			return bestUniversal
		}
		return bestExact
	}
	if bestExact != nil {
		return bestExact
	}
	return bestUniversal
}

func eligibleForRollout(r Release, deviceHash, model string) bool {
	trimmedModel := strings.TrimSpace(model)
	for _, target := range r.TargetModels {
		if trimmedModel != "" && strings.EqualFold(strings.TrimSpace(target), trimmedModel) {
			return true
		}
	}
	if r.RolloutPercent >= 100 {
		return true
	}
	if r.RolloutPercent <= 0 {
		return false
	}
	if strings.TrimSpace(deviceHash) == "" {
		return false
	}
	return BucketForDevice(deviceHash, r.VersionCode) < r.RolloutPercent
}
