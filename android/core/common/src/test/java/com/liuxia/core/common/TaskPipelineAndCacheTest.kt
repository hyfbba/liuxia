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
}
