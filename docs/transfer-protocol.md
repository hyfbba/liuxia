# 流匣跨端传输与 `.lxvault` 加密协议规范

## 1. 二进制分片帧（12 字节大端帧头）

所有文件分片在 WebRTC `RTCDataChannel` 与零落盘流式转发通道共用同一帧结构：

| 偏移 | 长度 | 字节序 | 字段说明 |
|------|------|--------|----------|
| 0    | 4B   | Big-Endian | `transferHash`（FNV-1a 32-bit 哈希） |
| 4    | 4B   | Big-Endian | `fileId`（单次传输内 1-based 编号） |
| 8    | 4B   | Big-Endian | `chunkIndex`（0-based 分片序号） |
| 12   | ≤64KB| Raw | 文件原始二进制分片载荷 |

## 2. JSON 控制帧状态机

1. 发送方先发 `FILE_OFFER`（含 `transferId`、`senderName`、`items`、`totalSize`），**未收到 `FILE_ACCEPT` 前严禁推送任何二进制分片**；
2. 接收方弹窗展示清单与保存目录，用户点击「确认保存」后发送 `FILE_ACCEPT`，否则发送 `FILE_REJECT`；
3. 每个文件推流完成后发送方发 `FILE_DONE`（携带流式计算的 `sha256`），接收方比对本地流式哈希后提示校验结果；
4. 任意时刻任一端发送 `TRANSFER_CANCEL` 立即中止推流并清理半成品临时文件；
5. 双向文字/剪贴板消息通过 `TEXT_MESSAGE` 帧即时同步。

## 3. `.lxvault` 跨端流式加密格式（`LXV1`）

详见共享跨语言黄金测试向量：[lxvault-golden.json](test-vectors/lxvault-golden.json)（TypeScript WebCrypto 与 Android Kotlin 均通过字节级一致测试）：

- `Magic` (`"LXV1"`, 4B) + `Version` (`1`, 1B) + `Salt` (16B) + `BaseNonce` (12B) + `ChunkSize` (4B BE) + `MetaLen` (4B BE) + `EncryptedMeta` (AES-256-GCM, counter=0, AAD=`"LXV1:META"`)
- 密钥派生：`PBKDF2-HMAC-SHA256`（200,000 次迭代，输出 256 位 AES 密钥）
- 数据块序列：`[ChunkCipherLen (4B BE) + AES-256-GCM(chunk, nonce=BaseNonce xor (index+1), AAD="LXV1"||u32be(index)||isFinal)]*`
- 终止标记：`0x00000000`（4B BE），严格防范截断与分块重排攻击。
