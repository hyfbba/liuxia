package release_test

import (
	"testing"

	"github.com/liuxia/server/internal/release"
)

func TestRolloutMatchingABIPercentWhitelistAndMinSDK(t *testing.T) {
	releases := []release.Release{
		{
			ID:             2,
			VersionName:    "1.2.0",
			VersionCode:    120,
			ABI:            "arm64-v8a",
			Channel:        "stable",
			MinOSSDK:       29,
			ForceUpdate:    true,
			RolloutPercent: 30,
			TargetModels:   []string{"Pixel 9 Pro"},
			Status:         "published",
		},
		{
			ID:             1,
			VersionName:    "1.1.0",
			VersionCode:    110,
			ABI:            "universal",
			Channel:        "stable",
			MinOSSDK:       26,
			ForceUpdate:    false,
			RolloutPercent: 100,
			Status:         "published",
		},
	}

	// Whitelisted model bypasses rollout percent
	got := release.MatchUpdate(releases, release.CheckQuery{
		CurrentVersionCode: 100,
		DeviceHash:         "device-never-in-30pct",
		Model:              "Pixel 9 Pro",
		SDK:                34,
		Channel:            "stable",
		ABI:                "arm64-v8a",
	})
	if got == nil || got.VersionCode != 120 || !got.ForceUpdate {
		t.Fatalf("expected whitelisted model to match v120 force update, got %+v", got)
	}

	// Below min_os_sdk for v120 falls back to universal v110
	gotLowSDK := release.MatchUpdate(releases, release.CheckQuery{
		CurrentVersionCode: 100,
		DeviceHash:         "any-device",
		Model:              "Pixel 9 Pro",
		SDK:                28,
		Channel:            "stable",
		ABI:                "arm64-v8a",
	})
	if gotLowSDK == nil || gotLowSDK.VersionCode != 110 || gotLowSDK.ABI != "universal" {
		t.Fatalf("expected SDK 28 device to fall back to universal v110, got %+v", gotLowSDK)
	}

	// Deterministic rollout bucketing for same deviceHash
	hits := 0
	for i := 0; i < 200; i++ {
		hash := "dev-hash-" + string(rune('A'+i%26)) + "-" + string(rune('0'+i%10)) + string(rune('a'+(i/10)%26))
		first := release.BucketForDevice(hash, 120)
		second := release.BucketForDevice(hash, 120)
		if first != second {
			t.Fatalf("BucketForDevice must be deterministic: %d vs %d", first, second)
		}
		if first < 30 {
			hits++
		}
	}
	if hits == 0 || hits == 200 {
		t.Fatalf("expected partial bucket distribution for 30%% rollout, got %d/200", hits)
	}
}
