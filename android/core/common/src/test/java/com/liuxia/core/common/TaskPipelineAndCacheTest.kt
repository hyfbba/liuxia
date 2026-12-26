package com.liuxia.core.common

import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

class TaskPipelineAndCacheTest {

    @get:Rule
    val tempFolder = TemporaryFolder()

    @Test
    fun cancellingRunningTaskInvokesCleanupAndDeletesPartialTempFiles() = runBlocking {
        val workDir = tempFolder.newFolder("work")
        val partial = File(workDir, "partial.tmp").apply { writeText("partial-bytes") }
        val engine = TaskPipelineEngine(maxConcurrency = 1)

        val taskId = engine.submit(
            title = "视频压缩测试",
            onCleanup = { partial.delete() }
        ) { reportProgress ->
            reportProgress(0.2f)
            delay(5000)
        }

        delay(80)
        engine.cancel(taskId)
        delay(80)

        val state = engine.tasks.value.first { it.id == taskId }
        assertEquals(PipelineTaskStatus.CANCELLED, state.status)
        assertFalse("partial temp file must be deleted on cancel", partial.exists())
        engine.shutdown()
    }

    @Test
    fun cacheGovernanceInspectsAndCleansTempWorkspaceAndOcrPacks() {
        val tempDir = tempFolder.newFolder("temp_cache")
        val transferDir = tempFolder.newFolder("transfer_cache")
        val ocrDir = tempFolder.newFolder("ocr_packs")

        File(tempDir, "a.tmp").writeBytes(ByteArray(2048))
        File(transferDir, "b.part").writeBytes(ByteArray(4096))
        File(ocrDir, "chi_sim.traineddata").writeBytes(ByteArray(8192))

        val gov = CacheGovernance(tempDir, transferDir, ocrDir)
        val before = gov.inspectBreakdown()
        assertEquals(2048L, before.processingTempBytes)
        assertEquals(4096L, before.transferTempBytes)
        assertEquals(8192L, before.ocrPacksBytes)
        assertEquals(14336L, before.totalBytes)

        gov.cleanTempCache()
        val afterTemp = gov.inspectBreakdown()
        assertEquals(0L, afterTemp.processingTempBytes)
        assertEquals(0L, afterTemp.transferTempBytes)
        assertEquals(8192L, afterTemp.ocrPacksBytes)

        assertTrue(gov.deleteOcrPack("chi_sim.traineddata"))
        assertEquals(0L, gov.inspectBreakdown().totalBytes)
    }

    @Test
    fun purgeInstalledUpdateApksImmediatelyReclaimsInstalledAndPartialApksOnly() {
        val tempDir = tempFolder.newFolder("temp_apk")
        val transferDir = tempFolder.newFolder("transfer_apk")
        val ocrDir = tempFolder.newFolder("ocr_apk")

        val installedApk = File(transferDir, "liuxia-update-103-arm64-v8a.apk").apply { writeBytes(ByteArray(4096)) }
        val olderApk = File(transferDir, "liuxia-update-101-arm64-v8a.apk").apply { writeBytes(ByteArray(2048)) }
        val newerPendingApk = File(transferDir, "liuxia-update-104-arm64-v8a.apk").apply { writeBytes(ByteArray(3072)) }
        val brokenPartial = File(transferDir, "liuxia-update-104-arm64-v8a.apk.downloading").apply { writeBytes(ByteArray(1024)) }
        val sharedCopy = File(tempDir, "流匣_分享安装包.apk").apply { writeBytes(ByteArray(2048)) }

        val gov = CacheGovernance(tempDir, transferDir, ocrDir)
        val reclaimed = gov.purgeInstalledUpdateApks(currentVersionCode = 103)

        assertEquals(4096L + 2048L + 1024L + 2048L, reclaimed)
        assertFalse(installedApk.exists())
        assertFalse(olderApk.exists())
        assertFalse(brokenPartial.exists())
        assertFalse(sharedCopy.exists())
        assertTrue("newer pending update APK should be preserved until installed", newerPendingApk.exists())
    }

    @Test
    fun sweepStaleFilesEnforcesMaxCacheByteCeilingByEvictingOldestFirst() {
        val tempDir = tempFolder.newFolder("temp_cap")
        val transferDir = tempFolder.newFolder("transfer_cap")
        val ocrDir = tempFolder.newFolder("ocr_cap")

        val now = System.currentTimeMillis()
        val f1 = File(tempDir, "oldest.mp4").apply {
            writeBytes(ByteArray(4000))
            setLastModified(now - 30_000L)
        }
        val f2 = File(tempDir, "middle.mp4").apply {
            writeBytes(ByteArray(4000))
            setLastModified(now - 20_000L)
        }
        val f3 = File(transferDir, "newest.mp4").apply {
            writeBytes(ByteArray(4000))
            setLastModified(now - 10_000L)
        }

        val gov = CacheGovernance(tempDir, transferDir, ocrDir)
        gov.sweepStaleFiles(maxAgeMs = 60L * 60 * 1000, maxCacheBytes = 5000L)

        assertFalse(f1.exists())
        assertFalse(f2.exists())
        assertTrue(f3.exists())
        assertTrue(gov.inspectBreakdown().totalBytes <= 5000L)
    }

    @Test
    fun sweepStaleFilesPreservesPendingNewerUpdateApkAndBumpsRevision() {
        val tempDir = tempFolder.newFolder("temp_pending")
        val transferDir = tempFolder.newFolder("transfer_pending")
        val ocrDir = tempFolder.newFolder("ocr_pending")

        val oldTime = System.currentTimeMillis() - 10L * 60 * 60 * 1000
        val pendingApk = File(transferDir, "liuxia-update-108-arm64-v8a.apk").apply {
            writeBytes(ByteArray(12_000))
            setLastModified(oldTime)
        }
        val staleTemp = File(tempDir, "old.tmp").apply {
            writeBytes(ByteArray(4_000))
            setLastModified(oldTime)
        }

        val gov = CacheGovernance(tempDir, transferDir, ocrDir)
        val revBefore = gov.cacheRevision.value
        gov.sweepStaleFiles(maxAgeMs = 60_000L, maxCacheBytes = 2_000L, currentVersionCode = 107)

        assertTrue("pending newer update APK must survive sweep", pendingApk.exists())
        assertFalse("stale temp file must be deleted", staleTemp.exists())
        assertTrue("cacheRevision must bump when files are removed", gov.cacheRevision.value > revBefore)
    }
}
