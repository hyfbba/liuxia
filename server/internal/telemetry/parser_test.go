package telemetry

import (
	"context"
	"path/filepath"
	"testing"

	"github.com/liuxia/server/internal/store"
)

func TestAnalyzeDiagnosticMedia3AndAppFrame(t *testing.T) {
	trace := `androidx.media3.transformer.ExportException: Video encoder error (video/hevc)
	at androidx.media3.transformer.TransformerInternal.handleError(TransformerInternal.java:412)
	at com.liuxia.feature.media.MediaTransformerEngine.execute(MediaTransformerEngine.kt:88)
	at android.os.Handler.dispatchMessage(Handler.java:106)`

	parsed := AnalyzeDiagnostic("media", "ExportException", trace, "压缩 4K 视频失败")
	if parsed.ExceptionClass != "ExportException" {
		t.Fatalf("expected ExportException (must not overwrite from at handleError frame), got %q", parsed.ExceptionClass)
	}
	if parsed.Category != "音视频硬件编解码" {
		t.Fatalf("expected Media3 category, got %q", parsed.Category)
	}
	if !parsed.RecommendCloudRule {
		t.Fatalf("expected cloud rule recommendation for Media3 codec failure")
	}
	if parsed.RootCauseFrame != "MediaTransformerEngine.execute(MediaTransformerEngine.kt:88)" {
		t.Fatalf("unexpected root frame: %q", parsed.RootCauseFrame)
	}
	if len(parsed.HighlightedFrames) != 3 || !parsed.HighlightedFrames[1].IsAppFrame {
		t.Fatalf("expected app frame highlighted")
	}
}

func TestIngestClusteringAndStatusWorkflow(t *testing.T) {
	db, err := store.Open(filepath.Join(t.TempDir(), "tel.db"))
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	defer func() {
		_, _ = db.SQL().Exec(`PRAGMA wal_checkpoint(TRUNCATE);`)
		_, _ = db.SQL().Exec(`PRAGMA journal_mode=DELETE;`)
		_ = db.Close()
	}()

	svc := NewService(db)
	ctx := context.Background()
	stack := "java.lang.NullPointerException: peer is null\n\tat com.liuxia.feature.transfer.engine.TransferCoordinator.send(TransferCoordinator.kt:311)"

	r1, err := svc.Ingest(ctx, Report{
		AppVersion:  "1.2.0",
		VersionCode: 102,
		DeviceBrand: "Xiaomi",
		DeviceModel: "24129PN74C",
		AndroidSDK:  35,
		Module:      "transfer",
		ErrorType:   "NullPointerException",
		StackTrace:  stack,
	}, "127.0.0.1")
	if err != nil {
		t.Fatalf("ingest 1: %v", err)
	}
	r2, err := svc.Ingest(ctx, Report{
		AppVersion:  "1.2.0",
		VersionCode: 102,
		DeviceBrand: "OPPO",
		DeviceModel: "PKB110",
		AndroidSDK:  35,
		Module:      "transfer",
		ErrorType:   "NullPointerException",
		StackTrace:  stack,
	}, "127.0.0.2")
	if err != nil {
		t.Fatalf("ingest 2: %v", err)
	}
	if r1.Fingerprint != r2.Fingerprint || r1.Fingerprint == "" {
		t.Fatalf("expected matching non-empty fingerprints, got %q vs %q", r1.Fingerprint, r2.Fingerprint)
	}

	groups, err := svc.ListIssueGroups(ctx, 10)
	if err != nil || len(groups) != 1 || groups[0].Count != 2 || groups[0].AffectedModels != 2 {
		t.Fatalf("unexpected groups: %+v err=%v", groups, err)
	}

	if _, err := svc.UpdateGroupStatus(ctx, r1.Fingerprint, "resolved", "已在 v1.2.1 判空修复"); err != nil {
		t.Fatalf("update group status: %v", err)
	}
	sum := svc.Summary(ctx)
	if sum.ResolvedCnt != 2 || sum.OpenCount != 0 {
		t.Fatalf("unexpected summary after resolve: %+v", sum)
	}
}
