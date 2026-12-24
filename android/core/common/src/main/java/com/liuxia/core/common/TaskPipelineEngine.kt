package com.liuxia.core.common

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

enum class PipelineTaskStatus {
    QUEUED,
    RUNNING,
    SUCCEEDED,
    CANCELLED,
    FAILED
}

data class PipelineTask(
    val id: String,
    val title: String,
    val progress: Float = 0f,
    val status: PipelineTaskStatus = PipelineTaskStatus.QUEUED,
    val detail: String = "",
    val errorMessage: String? = null
)

class TaskPipelineEngine(
    maxConcurrency: Int = 2,
    dispatcher: CoroutineDispatcher = Dispatchers.IO
) {
    private val scope = CoroutineScope(SupervisorJob() + dispatcher)
    private val semaphore = Semaphore(maxConcurrency.coerceAtLeast(1))
    private val jobs = ConcurrentHashMap<String, Job>()
    private val cleanups = ConcurrentHashMap<String, () -> Unit>()

    private val _tasks = MutableStateFlow<List<PipelineTask>>(emptyList())
    val tasks: StateFlow<List<PipelineTask>> = _tasks.asStateFlow()

    fun submit(
        title: String,
        onCleanup: (() -> Unit)? = null,
        block: suspend (reportProgress: (Float) -> Unit) -> Unit
    ): String {
        val id = "task_${UUID.randomUUID().toString().take(8)}"
        if (onCleanup != null) {
            cleanups[id] = onCleanup
        }
        _tasks.update { listOf(PipelineTask(id = id, title = title)) + it }

        val job = scope.launch {
            try {
                semaphore.withPermit {
                    updateTask(id) { it.copy(status = PipelineTaskStatus.RUNNING) }
                    block { progress ->
                        updateTask(id) { it.copy(progress = progress.coerceIn(0f, 1f)) }
                    }
                    updateTask(id) { it.copy(progress = 1f, status = PipelineTaskStatus.SUCCEEDED) }
                }
            } catch (_: CancellationException) {
                runCleanup(id)
                updateTask(id) { it.copy(status = PipelineTaskStatus.CANCELLED, detail = "已取消并清理临时文件") }
            } catch (t: Throwable) {
                runCleanup(id)
                updateTask(id) {
                    it.copy(
                        status = PipelineTaskStatus.FAILED,
                        errorMessage = t.message ?: "处理失败"
                    )
                }
            } finally {
                jobs.remove(id)
                cleanups.remove(id)
            }
        }
        jobs[id] = job
        return id
    }

    fun cancel(taskId: String) {
        jobs[taskId]?.cancel()
        runCleanup(taskId)
        updateTask(taskId) {
            if (it.status == PipelineTaskStatus.QUEUED || it.status == PipelineTaskStatus.RUNNING) {
                it.copy(status = PipelineTaskStatus.CANCELLED, detail = "已取消并清理临时文件")
            } else {
                it
            }
        }
    }

    fun clearFinished() {
        _tasks.update { list ->
            list.filter { it.status == PipelineTaskStatus.QUEUED || it.status == PipelineTaskStatus.RUNNING }
        }
    }

    fun shutdown() {
        jobs.keys.toList().forEach(::cancel)
        scope.cancel()
    }

    private fun runCleanup(taskId: String) {
        cleanups.remove(taskId)?.let { cleanup ->
            runCatching { cleanup() }
        }
    }

    private fun updateTask(id: String, transform: (PipelineTask) -> PipelineTask) {
        _tasks.update { list -> list.map { if (it.id == id) transform(it) else it } }
    }
}
