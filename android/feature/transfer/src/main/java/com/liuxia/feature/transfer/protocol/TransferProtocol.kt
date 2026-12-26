package com.liuxia.feature.transfer.protocol

import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.ConcurrentHashMap

data class OfferFileItem(
    val fileId: Int,
    val name: String,
    val size: Long,
    val mime: String,
    val category: String = "file"
)

object TransferProtocol {
    sealed interface Control {
        data class FileOffer(
            val transferId: String,
            val senderName: String,
            val items: List<OfferFileItem>,
            val totalSize: Long,
            val lanWorkbenchUrl: String = ""
        ) : Control

        data class FileAccept(
            val transferId: String,
            val acceptedFileIds: Set<Int>
        ) : Control

        data class LanDirectAccepted(val transferId: String) : Control
        data class FileReject(val transferId: String, val reason: String) : Control
        data class TransferCancel(val transferId: String, val reason: String) : Control
        data class FileDone(val transferId: String, val fileId: Int, val sha256: String, val totalChunks: Int = 0) : Control
        data class FileAck(val transferId: String, val fileId: Int, val verified: Boolean) : Control
        data class TextMessage(val id: String, val text: String, val timestamp: Long) : Control
        data object RequestLanTurbo : Control
        data class LanTurboInfo(val url: String, val error: String = "") : Control
        data class Unknown(val type: String) : Control
    }

    fun encodeFileOffer(
        transferId: String,
        senderName: String,
        items: List<OfferFileItem>,
        totalSize: Long,
        lanWorkbenchUrl: String = ""
    ): String {
        val arr = JSONArray()
        items.forEach { item ->
            arr.put(
                JSONObject().apply {
                    put("fileId", item.fileId)
                    put("name", item.name)
                    put("size", item.size)
                    put("mime", item.mime)
                    put("category", item.category)
                }
            )
        }
        return JSONObject().apply {
            put("type", "FILE_OFFER")
            put("transferId", transferId)
            put("senderName", senderName)
            put("items", arr)
            put("totalSize", totalSize)
            if (lanWorkbenchUrl.isNotBlank()) put("lanWorkbenchUrl", lanWorkbenchUrl)
        }.toString()
    }

    fun encodeLanDirectAccepted(transferId: String): String =
        JSONObject().apply {
            put("type", "LAN_DIRECT_ACCEPTED")
            put("transferId", transferId)
        }.toString()

    fun encodeFileAccept(transferId: String, acceptedFileIds: Collection<Int>): String {
        val arr = JSONArray()
        acceptedFileIds.forEach { arr.put(it) }
        return JSONObject().apply {
            put("type", "FILE_ACCEPT")
            put("transferId", transferId)
            put("acceptedFileIds", arr)
        }.toString()
    }

    fun encodeFileReject(transferId: String, reason: String): String =
        JSONObject().apply {
            put("type", "FILE_REJECT")
            put("transferId", transferId)
            put("reason", reason)
        }.toString()

    fun encodeTransferCancel(transferId: String, reason: String): String =
        JSONObject().apply {
            put("type", "TRANSFER_CANCEL")
            put("transferId", transferId)
            put("reason", reason)
        }.toString()

    fun encodeFileDone(transferId: String, fileId: Int, sha256: String, totalChunks: Int = 0): String =
        JSONObject().apply {
            put("type", "FILE_DONE")
            put("transferId", transferId)
            put("fileId", fileId)
            put("sha256", sha256)
            if (totalChunks > 0) put("totalChunks", totalChunks)
        }.toString()

    fun encodeFileAck(transferId: String, fileId: Int, verified: Boolean): String =
        JSONObject().apply {
            put("type", "FILE_ACK")
            put("transferId", transferId)
            put("fileId", fileId)
            put("verified", verified)
        }.toString()

    fun encodeTextMessage(id: String, text: String, timestamp: Long): String =
        JSONObject().apply {
            put("type", "TEXT_MESSAGE")
            put("id", id)
            put("text", text)
            put("timestamp", timestamp)
        }.toString()

    fun encodeRequestLanTurbo(): String =
        JSONObject().apply {
            put("type", "REQUEST_LAN_TURBO")
        }.toString()

    fun encodeLanTurboInfo(url: String, error: String = ""): String =
        JSONObject().apply {
            put("type", "LAN_TURBO_INFO")
            put("url", url)
            if (error.isNotBlank()) put("error", error)
        }.toString()

    fun parseControl(rawJson: String): Control {
        val obj = JSONObject(rawJson)
        return when (val type = obj.optString("type")) {
            "FILE_OFFER" -> {
                val arr = obj.optJSONArray("items") ?: JSONArray()
                val items = buildList {
                    for (i in 0 until arr.length()) {
                        val o = arr.getJSONObject(i)
                        add(
                            OfferFileItem(
                                fileId = o.getInt("fileId"),
                                name = o.getString("name"),
                                size = o.getLong("size"),
                                mime = o.optString("mime", "application/octet-stream"),
                                category = o.optString("category", "file")
                            )
                        )
                    }
                }
                Control.FileOffer(
                    transferId = obj.getString("transferId"),
                    senderName = obj.optString("senderName", "已配对设备"),
                    items = items,
                    totalSize = obj.optLong("totalSize", items.sumOf { it.size }),
                    lanWorkbenchUrl = obj.optString("lanWorkbenchUrl", "")
                )
            }
            "FILE_ACCEPT" -> {
                val arr = obj.optJSONArray("acceptedFileIds") ?: JSONArray()
                val ids = buildSet {
                    for (i in 0 until arr.length()) add(arr.getInt(i))
                }
                Control.FileAccept(obj.getString("transferId"), ids)
            }
            "LAN_DIRECT_ACCEPTED" -> Control.LanDirectAccepted(obj.getString("transferId"))
            "FILE_REJECT" -> Control.FileReject(
                obj.getString("transferId"),
                obj.optString("reason", "对方拒绝接收")
            )
            "TRANSFER_CANCEL" -> Control.TransferCancel(
                obj.getString("transferId"),
                obj.optString("reason", "传输已取消")
            )
            "FILE_DONE" -> Control.FileDone(
                obj.getString("transferId"),
                obj.getInt("fileId"),
                obj.optString("sha256", ""),
                obj.optInt("totalChunks", 0)
            )
            "FILE_ACK" -> Control.FileAck(
                obj.getString("transferId"),
                obj.getInt("fileId"),
                obj.optBoolean("verified", false)
            )
            "TEXT_MESSAGE" -> Control.TextMessage(
                obj.optString("id", ""),
                obj.optString("text", ""),
                obj.optLong("timestamp", 0L)
            )
            "REQUEST_LAN_TURBO" -> Control.RequestLanTurbo
            "LAN_TURBO_INFO" -> Control.LanTurboInfo(
                url = obj.optString("url", ""),
                error = obj.optString("error", "")
            )
            else -> Control.Unknown(type)
        }
    }
}

class TransferChannelState(
    private val iceTimeoutMs: Long = 5_000L
) {
    private val acceptedTransfers = ConcurrentHashMap<String, Boolean>()
    @Volatile
    private var pairingStartedAtMs: Long = 0L
    @Volatile
    private var p2pConnected: Boolean = false

    fun registerPendingOffer(transferId: String) {
        acceptedTransfers[transferId] = false
    }

    fun markAccepted(transferId: String) {
        acceptedTransfers[transferId] = true
    }

    fun clearOffer(transferId: String) {
        acceptedTransfers.remove(transferId)
    }

    fun canPushChunks(transferId: String): Boolean = acceptedTransfers[transferId] == true

    fun onPairingStarted(nowMs: Long) {
        pairingStartedAtMs = nowMs
        p2pConnected = false
    }

    fun onP2pConnected() {
        p2pConnected = true
    }

    fun shouldFallbackToRelay(nowMs: Long): Boolean {
        if (p2pConnected || pairingStartedAtMs == 0L) return false
        return (nowMs - pairingStartedAtMs) >= iceTimeoutMs
    }
}
