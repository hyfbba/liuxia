package com.liuxia.feature.transfer.lan2

import android.content.Context
import android.net.wifi.WifiManager
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import org.json.JSONArray
import org.json.JSONObject
import java.net.DatagramPacket
import java.net.Inet4Address
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.MulticastSocket
import java.net.NetworkInterface
import java.net.SocketTimeoutException
import java.nio.charset.StandardCharsets
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.concurrent.thread

data class LanV2DiscoveredPeer(
    val deviceId: String,
    val name: String,
    val platform: String,
    val tcpPort: Int,
    val certFp16: String,
    val lanIps: List<String>,
    val caps: List<String>,
    val lastSeenMs: Long,
    val trusted: Boolean = false
)

/**
 * Pure-Kotlin LAN v2 UDP multicast (`239.255.88.77:45880`) + subnet broadcast peer discovery
 * compatible byte-for-byte with Desktop `desktop/src-tauri/src/net/discovery.rs`.
 * Works across home Wi-Fi routers, phone 5G hotspots (`ap0`/`swlan0`), and USB tethering.
 */
class LanV2DiscoveryManager(
    private val context: Context,
    private val identityStore: LanV2IdentityStore,
    private val deviceNameProvider: () -> String,
    private val tcpPortProvider: () -> Int
) {
    companion object {
        const val DISCOVERY_UDP_PORT = 45880
        const val DISCOVERY_MCAST_IP = "239.255.88.77"
        const val MAX_DISCOVERY_PACKET_BYTES = 512
        const val ANNOUNCE_INTERVAL_MS = 3_000L
        const val PEER_TTL_MS = 15_000L
        const val MAX_PEERS = 64

        private val EXCLUDED_IFACE_PREFIXES = listOf(
            "lo", "tun", "tap", "ppp", "wg", "rmnet", "ccmni", "v4-rmnet", "clat", "dummy"
        )

        fun parsePacket(bytes: ByteArray, selfId: String, nowMs: Long): ParsedPacket? {
            if (bytes.isEmpty() || bytes.size > MAX_DISCOVERY_PACKET_BYTES) return null
            val json = runCatching { JSONObject(String(bytes, StandardCharsets.UTF_8)) }.getOrNull()
                ?: return null
            if (json.optInt("v", -1) != LanV2FrameCodec.PROTOCOL_VERSION) return null
            val id = json.optString("id").trim()
            if (id.isEmpty() || id.length > 128 || id == selfId.trim() || id.any { it.isISOControl() }) {
                return null
            }
            return when (json.optString("type")) {
                "BYE" -> ParsedPacket.Bye(id)
                "ANNOUNCE" -> {
                    val port = json.optInt("tcpPort", 0)
                    if (port !in 1..65535) return null
                    val fp = json.optString("certFp").trim().lowercase(Locale.ROOT)
                    if (!LanV2CryptoUtil.isFp16Hex(fp)) return null
                    val platform = sanitizeText(json.optString("platform"))
                    val name = sanitizeText(json.optString("name"))
                    if (platform.isEmpty() || platform.length > 32 || name.isEmpty()) return null
                    val ipsArr = json.optJSONArray("lanIps") ?: return null
                    val ips = buildList {
                        for (i in 0 until ipsArr.length()) {
                            val ip = ipsArr.optString(i).trim()
                            if (LanV2FrameCodec.isValidIpv4(ip)) {
                                val parsed = runCatching { InetAddress.getByName(ip) }.getOrNull()
                                if (parsed != null && LanV2FrameCodec.isPrivateLanIpv4(parsed) && !contains(ip)) {
                                    add(ip)
                                }
                            }
                            if (size >= 3) break
                        }
                    }
                    if (ips.isEmpty()) return null
                    val capsArr = json.optJSONArray("caps")
                    val caps = buildList {
                        if (capsArr != null) {
                            for (i in 0 until capsArr.length()) {
                                val c = sanitizeText(capsArr.optString(i))
                                if (c.isNotEmpty() && c.length <= 32) add(c)
                                if (size >= 16) break
                            }
                        }
                    }
                    ParsedPacket.Announce(
                        LanV2DiscoveredPeer(
                            deviceId = id,
                            name = name,
                            platform = platform,
                            tcpPort = port,
                            certFp16 = fp,
                            lanIps = ips,
                            caps = caps,
                            lastSeenMs = nowMs
                        )
                    )
                }
                else -> null
            }
        }

        fun encodeAnnouncePacket(
            selfId: String,
            name: String,
            tcpPort: Int,
            certFp16: String,
            lanIps: List<String>
        ): ByteArray? {
            if (tcpPort !in 1..65535 || lanIps.isEmpty()) return null
            var cleanName = sanitizeText(name).ifEmpty { "安卓设备" }
            val caps = JSONArray(listOf("folder", "resume64m", "clipboard", "tls13"))
            val ipsJson = JSONArray(lanIps.take(3))
            while (cleanName.isNotEmpty()) {
                val payload = JSONObject().apply {
                    put("v", LanV2FrameCodec.PROTOCOL_VERSION)
                    put("type", "ANNOUNCE")
                    put("id", selfId)
                    put("name", cleanName)
                    put("platform", "android")
                    put("tcpPort", tcpPort)
                    put("certFp", certFp16.lowercase(Locale.ROOT))
                    put("lanIps", ipsJson)
                    put("caps", caps)
                }.toString().toByteArray(StandardCharsets.UTF_8)
                if (payload.size <= MAX_DISCOVERY_PACKET_BYTES) return payload
                cleanName = cleanName.dropLast(1)
            }
            return null
        }

        fun encodeByePacket(selfId: String): ByteArray = JSONObject().apply {
            put("v", LanV2FrameCodec.PROTOCOL_VERSION)
            put("type", "BYE")
            put("id", selfId)
        }.toString().toByteArray(StandardCharsets.UTF_8)

        private fun sanitizeText(raw: String): String =
            raw.filterNot { it.isISOControl() }.trim().take(64)
    }

    sealed interface ParsedPacket {
        data class Announce(val peer: LanV2DiscoveredPeer) : ParsedPacket
        data class Bye(val deviceId: String) : ParsedPacket
    }

    private data class LanNicInfo(
        val iface: NetworkInterface,
        val ip: Inet4Address,
        val broadcast: Inet4Address?
    )

    private val running = AtomicBoolean(false)
    private val peersMap = ConcurrentHashMap<String, LanV2DiscoveredPeer>()
    private val _peers = MutableStateFlow<List<LanV2DiscoveredPeer>>(emptyList())
    val peers: StateFlow<List<LanV2DiscoveredPeer>> = _peers.asStateFlow()

    @Volatile
    private var socket: MulticastSocket? = null
    @Volatile
    private var multicastLock: WifiManager.MulticastLock? = null
    @Volatile
    private var rxThread: Thread? = null
    @Volatile
    private var txThread: Thread? = null

    fun start() {
        if (!running.compareAndSet(false, true)) return
        val identity = identityStore.getOrCreateIdentity()
        val mcastGroup = runCatching { InetAddress.getByName(DISCOVERY_MCAST_IP) }.getOrNull() ?: run {
            running.set(false)
            return
        }

        runCatching {
            val wm = context.applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
            multicastLock = wm?.createMulticastLock("liuxia_lan2_discovery")?.apply {
                setReferenceCounted(false)
                acquire()
            }
        }

        val sock = runCatching {
            MulticastSocket(null).apply {
                reuseAddress = true
                broadcast = true
                soTimeout = 350
                bind(InetSocketAddress(DISCOVERY_UDP_PORT))
            }
        }.getOrElse {
            // Fallback to ephemeral port if 45880 is busy so outbound broadcasts still work
            runCatching {
                MulticastSocket(null).apply {
                    reuseAddress = true
                    broadcast = true
                    soTimeout = 350
                    bind(InetSocketAddress(0))
                }
            }.getOrNull()
        }

        if (sock == null) {
            releaseMulticastLock()
            running.set(false)
            return
        }
        socket = sock

        val mcastSockAddr = InetSocketAddress(mcastGroup, DISCOVERY_UDP_PORT)
        val joinedIfaces = HashSet<String>()
        fun ensureJoinedOnActiveNics(nics: List<LanNicInfo>) {
            for (nic in nics) {
                if (joinedIfaces.add(nic.iface.name)) {
                    runCatching { sock.joinGroup(mcastSockAddr, nic.iface) }
                }
            }
            if (joinedIfaces.isEmpty()) {
                @Suppress("DEPRECATION")
                runCatching { sock.joinGroup(mcastGroup) }
            }
        }

        rxThread = thread(name = "liuxia-lan2-disc-rx", isDaemon = true) {
            val buf = ByteArray(2048)
            while (running.get()) {
                val pkt = DatagramPacket(buf, buf.size)
                try {
                    sock.receive(pkt)
                    val slice = pkt.data.copyOfRange(pkt.offset, pkt.offset + pkt.length)
                    val now = System.currentTimeMillis()
                    when (val parsed = parsePacket(slice, identity.deviceId, now)) {
                        is ParsedPacket.Announce -> {
                            if (peersMap.size < MAX_PEERS || peersMap.containsKey(parsed.peer.deviceId)) {
                                val trusted = identityStore.hasTrustedEntry(parsed.peer.deviceId)
                                peersMap[parsed.peer.deviceId] = parsed.peer.copy(trusted = trusted)
                                publishSnapshot(now)
                            }
                        }
                        is ParsedPacket.Bye -> {
                            if (peersMap.remove(parsed.deviceId) != null) {
                                publishSnapshot(now)
                            }
                        }
                        null -> Unit
                    }
                } catch (_: SocketTimeoutException) {
                    pruneExpired(System.currentTimeMillis())
                } catch (_: Throwable) {
                    if (!running.get()) break
                    try {
                        Thread.sleep(200)
                    } catch (_: InterruptedException) {
                        break
                    }
                }
            }
        }

        txThread = thread(name = "liuxia-lan2-disc-tx", isDaemon = true) {
            while (running.get()) {
                val nics = enumeratePrivateLanNics()
                ensureJoinedOnActiveNics(nics)
                val tcpPort = tcpPortProvider()
                val ips = nics.mapNotNull { it.ip.hostAddress }.distinct().take(3)
                val packet = encodeAnnouncePacket(
                    selfId = identity.deviceId,
                    name = deviceNameProvider(),
                    tcpPort = tcpPort,
                    certFp16 = identity.certFp16,
                    lanIps = ips
                )
                if (packet != null) {
                    sendToAllLanTargets(sock, packet, mcastGroup, nics)
                }
                pruneExpired(System.currentTimeMillis())
                val sleepEnd = System.currentTimeMillis() + ANNOUNCE_INTERVAL_MS
                while (running.get() && System.currentTimeMillis() < sleepEnd) {
                    try {
                        Thread.sleep(250)
                    } catch (_: InterruptedException) {
                        break
                    }
                }
            }
        }
    }

    fun triggerImmediateAnnounce() {
        val sock = socket ?: return
        if (!running.get()) return
        thread(name = "liuxia-lan2-disc-burst", isDaemon = true) {
            val identity = identityStore.getOrCreateIdentity()
            val nics = enumeratePrivateLanNics()
            val mcastGroup = runCatching { InetAddress.getByName(DISCOVERY_MCAST_IP) }.getOrNull() ?: return@thread
            val pkt = encodeAnnouncePacket(
                selfId = identity.deviceId,
                name = deviceNameProvider(),
                tcpPort = tcpPortProvider(),
                certFp16 = identity.certFp16,
                lanIps = nics.mapNotNull { it.ip.hostAddress }.distinct().take(3)
            ) ?: return@thread
            sendToAllLanTargets(sock, pkt, mcastGroup, nics)
        }
    }

    fun refreshTrustBadges() {
        val now = System.currentTimeMillis()
        var changed = false
        for ((id, peer) in peersMap) {
            val trusted = identityStore.hasTrustedEntry(id)
            if (peer.trusted != trusted) {
                peersMap[id] = peer.copy(trusted = trusted)
                changed = true
            }
        }
        if (changed) publishSnapshot(now)
    }

    fun stop() {
        if (!running.compareAndSet(true, false)) return
        val sock = socket
        socket = null
        val tx = txThread
        val rx = rxThread
        txThread = null
        rxThread = null
        tx?.interrupt()
        // Send BYE cleanly before closing socket
        if (sock != null) {
            runCatching {
                val id = identityStore.getOrCreateIdentity().deviceId
                val bye = encodeByePacket(id)
                val mcastGroup = InetAddress.getByName(DISCOVERY_MCAST_IP)
                sendToAllLanTargets(sock, bye, mcastGroup, enumeratePrivateLanNics())
            }
            runCatching { sock.close() }
        }
        rx?.interrupt()
        releaseMulticastLock()
    }

    private fun sendToAllLanTargets(
        sock: MulticastSocket,
        payload: ByteArray,
        mcastGroup: InetAddress,
        nics: List<LanNicInfo>
    ) {
        val sentBroadcasts = HashSet<String>()
        for (nic in nics) {
            runCatching {
                sock.networkInterface = nic.iface
                sock.send(DatagramPacket(payload, payload.size, mcastGroup, DISCOVERY_UDP_PORT))
            }
            val bcast = nic.broadcast
            if (bcast != null && sentBroadcasts.add(bcast.hostAddress.orEmpty())) {
                runCatching {
                    sock.send(DatagramPacket(payload, payload.size, bcast, DISCOVERY_UDP_PORT))
                }
            }
        }
        runCatching {
            val globalBcast = InetAddress.getByName("255.255.255.255")
            sock.send(DatagramPacket(payload, payload.size, globalBcast, DISCOVERY_UDP_PORT))
        }
    }

    private fun pruneExpired(nowMs: Long) {
        var changed = false
        val it = peersMap.entries.iterator()
        while (it.hasNext()) {
            val entry = it.next()
            if (nowMs - entry.value.lastSeenMs > PEER_TTL_MS) {
                it.remove()
                changed = true
            }
        }
        if (changed) publishSnapshot(nowMs)
    }

    private fun publishSnapshot(nowMs: Long) {
        val list = peersMap.values
            .filter { nowMs - it.lastSeenMs <= PEER_TTL_MS }
            .sortedWith(
                compareByDescending<LanV2DiscoveredPeer> { it.trusted }
                    .thenByDescending { it.platform == "windows" }
                    .thenBy { it.name.lowercase(Locale.ROOT) }
            )
        _peers.value = list
    }

    private fun releaseMulticastLock() {
        runCatching {
            multicastLock?.let { if (it.isHeld) it.release() }
        }
        multicastLock = null
    }

    private fun enumeratePrivateLanNics(): List<LanNicInfo> {
        val out = mutableListOf<LanNicInfo>()
        runCatching {
            val ifaces = NetworkInterface.getNetworkInterfaces() ?: return@runCatching
            while (ifaces.hasMoreElements()) {
                val ni = ifaces.nextElement()
                val lower = ni.name.lowercase(Locale.ROOT)
                if (!ni.isUp || ni.isLoopback || ni.isPointToPoint || ni.isVirtual) continue
                if (EXCLUDED_IFACE_PREFIXES.any { lower.startsWith(it) }) continue
                for (ia in ni.interfaceAddresses) {
                    val addr = ia.address
                    if (addr is Inet4Address && LanV2FrameCodec.isPrivateLanIpv4(addr)) {
                        val bcast = ia.broadcast as? Inet4Address
                        out.add(LanNicInfo(ni, addr, bcast))
                    }
                }
            }
        }
        return out.sortedByDescending { nic ->
            val n = nic.iface.name.lowercase(Locale.ROOT)
            when {
                n.startsWith("wlan") || n.startsWith("ap") || n.startsWith("swlan") -> 100
                n.startsWith("eth") || n.startsWith("rndis") || n.startsWith("ncm") -> 80
                else -> 50
            }
        }
    }
}
