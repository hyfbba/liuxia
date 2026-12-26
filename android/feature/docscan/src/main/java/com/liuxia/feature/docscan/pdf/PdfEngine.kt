package com.liuxia.feature.docscan.pdf

import android.graphics.Bitmap
import com.tom_roush.pdfbox.android.PDFBoxResourceLoader
import com.tom_roush.pdfbox.cos.COSArray
import com.tom_roush.pdfbox.cos.COSBase
import com.tom_roush.pdfbox.cos.COSDictionary
import com.tom_roush.pdfbox.cos.COSName
import com.tom_roush.pdfbox.io.MemoryUsageSetting
import com.tom_roush.pdfbox.multipdf.PDFMergerUtility
import com.tom_roush.pdfbox.pdmodel.PDDocument
import com.tom_roush.pdfbox.pdmodel.PDPage
import com.tom_roush.pdfbox.pdmodel.PDPageContentStream
import com.tom_roush.pdfbox.pdmodel.PDResources
import com.tom_roush.pdfbox.pdmodel.common.PDRectangle
import com.tom_roush.pdfbox.pdmodel.common.PDStream
import com.tom_roush.pdfbox.pdmodel.encryption.AccessPermission
import com.tom_roush.pdfbox.pdmodel.encryption.StandardProtectionPolicy
import com.tom_roush.pdfbox.pdmodel.font.PDType1Font
import com.tom_roush.pdfbox.pdmodel.graphics.image.JPEGFactory
import com.tom_roush.pdfbox.pdmodel.graphics.image.LosslessFactory
import com.tom_roush.pdfbox.pdmodel.graphics.state.RenderingMode
import java.io.ByteArrayInputStream
import java.io.File

object PdfEngine {

    fun pageCount(pdfFile: File, password: String = ""): Int {
        PDDocument.load(pdfFile, password, MemoryUsageSetting.setupMixed(16L * 1024L * 1024L)).use { doc ->
            return doc.numberOfPages
        }
    }

    fun mergePdfs(sources: List<File>, output: File): File {
        require(sources.isNotEmpty()) { "至少需要 1 个 PDF 文件" }
        output.parentFile?.mkdirs()
        val merger = PDFMergerUtility()
        sources.forEach { merger.addSource(it) }
        merger.destinationFileName = output.absolutePath
        merger.mergeDocuments(MemoryUsageSetting.setupMixed(16L * 1024L * 1024L))
        return output
    }

    fun splitPdf(source: File, startPage1Based: Int, endPage1Based: Int, output: File): File {
        output.parentFile?.mkdirs()
        PDDocument.load(source, MemoryUsageSetting.setupMixed(16L * 1024L * 1024L)).use { src ->
            val total = src.numberOfPages
            require(total > 0) { "所选 PDF 不包含任何页面" }
            val s = startPage1Based.coerceIn(1, total)
            val e = endPage1Based.coerceIn(s, total)
            PDDocument().use { dst ->
                for (p in s..e) {
                    dst.importPage(src.getPage(p - 1))
                }
                dst.save(output)
            }
        }
        return output
    }

    fun reorderPages(source: File, newOrderZeroBased: List<Int>, output: File): File {
        require(newOrderZeroBased.isNotEmpty()) { "页码顺序不能为空" }
        output.parentFile?.mkdirs()
        PDDocument.load(source, MemoryUsageSetting.setupMixed(16L * 1024L * 1024L)).use { src ->
            PDDocument().use { dst ->
                for (idx in newOrderZeroBased) {
                    if (idx in 0 until src.numberOfPages) {
                        dst.importPage(src.getPage(idx))
                    }
                }
                dst.save(output)
            }
        }
        return output
    }

    fun imagesToPdf(bitmaps: List<Bitmap>, output: File, jpegQuality: Float = 0.85f): File {
        require(bitmaps.isNotEmpty()) { "至少需要 1 张图片" }
        output.parentFile?.mkdirs()
        PDDocument().use { doc ->
            for (bmp in bitmaps) {
                val maxPt = 842f // A4 long edge in PDF points
                val maxPx = maxOf(bmp.width, bmp.height).coerceAtLeast(1).toFloat()
                val scale = if (maxPx > maxPt) maxPt / maxPx else 1f
                val pageW = (bmp.width * scale).coerceAtLeast(72f)
                val pageH = (bmp.height * scale).coerceAtLeast(72f)
                val page = PDPage(PDRectangle(pageW, pageH))
                doc.addPage(page)
                val img = JPEGFactory.createFromImage(doc, bmp, jpegQuality.coerceIn(0.2f, 0.95f))
                PDPageContentStream(doc, page).use { cs ->
                    cs.drawImage(img, 0f, 0f, pageW, pageH)
                }
            }
            doc.save(output)
        }
        return output
    }

    fun overlaySignature(
        sourcePdf: File,
        pageIndexZeroBased: Int,
        signatureBitmap: Bitmap,
        normX: Float,
        normY: Float,
        widthRatio: Float,
        output: File
    ): File {
        output.parentFile?.mkdirs()
        PDDocument.load(sourcePdf, MemoryUsageSetting.setupMixed(16L * 1024L * 1024L)).use { doc ->
            require(doc.numberOfPages > 0) { "所选 PDF 不包含任何页面" }
            val resolvedIndex = if (pageIndexZeroBased < 0) {
                doc.numberOfPages - 1
            } else {
                pageIndexZeroBased.coerceIn(0, doc.numberOfPages - 1)
            }
            val page = doc.getPage(resolvedIndex)
            val box = page.mediaBox
            val rotation = ((page.rotation % 360) + 360) % 360
            val isSwapped = rotation == 90 || rotation == 270
            val visualW = if (isSwapped) box.height else box.width
            val visualH = if (isSwapped) box.width else box.height
            val drawW = visualW * widthRatio.coerceIn(0.1f, 0.6f)
            val drawH = (drawW * (signatureBitmap.height.toFloat() / signatureBitmap.width.coerceAtLeast(1)))
                .coerceAtMost(visualH * 0.45f)
            val drawX = (visualW * normX.coerceIn(0f, 0.9f))
                .coerceIn(0f, (visualW - drawW).coerceAtLeast(0f))
            val drawY = (visualH * (1f - normY.coerceIn(0.1f, 1f)))
                .coerceIn(0f, (visualH - drawH).coerceAtLeast(0f))
            val img = LosslessFactory.createFromImage(doc, signatureBitmap)
            PDPageContentStream(doc, page, PDPageContentStream.AppendMode.APPEND, true, true).use { cs ->
                if (rotation != 0) {
                    cs.saveGraphicsState()
                    val m = when (rotation) {
                        90 -> com.tom_roush.pdfbox.util.Matrix(0f, 1f, -1f, 0f, box.upperRightX, box.lowerLeftY)
                        180 -> com.tom_roush.pdfbox.util.Matrix(-1f, 0f, 0f, -1f, box.upperRightX, box.upperRightY)
                        270 -> com.tom_roush.pdfbox.util.Matrix(0f, -1f, 1f, 0f, box.lowerLeftX, box.upperRightY)
                        else -> com.tom_roush.pdfbox.util.Matrix()
                    }
                    cs.transform(m)
                    cs.drawImage(img, drawX, drawY, drawW, drawH)
                    cs.restoreGraphicsState()
                } else {
                    cs.drawImage(img, box.lowerLeftX + drawX, box.lowerLeftY + drawY, drawW, drawH)
                }
            }
            doc.save(output)
        }
        return output
    }

    /**
     * Appends an invisible selectable/searchable text layer onto specified PDF pages (Dual-layer PDF)
     * without overwriting existing image content streams, preserving full CJK/Unicode text via PDF
     * `/ActualText` UTF-16BE marked-content spans alongside standard invisible text operators.
     */
    fun appendSearchableTextLayer(
        sourcePdf: File,
        pageTexts: Map<Int, String>,
        output: File
    ): File {
        output.parentFile?.mkdirs()
        PDDocument.load(sourcePdf, MemoryUsageSetting.setupMixed(16L * 1024L * 1024L)).use { doc ->
            for ((pageIdx, text) in pageTexts) {
                if (pageIdx !in 0 until doc.numberOfPages || text.isBlank()) continue
                val page = doc.getPage(pageIdx)

                val resources = page.resources ?: PDResources().also { page.resources = it }
                val fontDict = COSDictionary().apply {
                    setItem(COSName.TYPE, COSName.FONT)
                    setItem(COSName.SUBTYPE, COSName.TYPE1)
                    setItem(COSName.BASE_FONT, COSName.getPDFName("Helvetica"))
                }
                val fonts = resources.cosObject.getCOSDictionary(COSName.FONT)
                    ?: COSDictionary().also { resources.cosObject.setItem(COSName.FONT, it) }
                var keyIdx = 1
                while (fonts.containsKey(COSName.getPDFName("LXF$keyIdx"))) keyIdx++
                val fontKey = "LXF$keyIdx"
                fonts.setItem(COSName.getPDFName(fontKey), fontDict)

                val lines = text.lines().flatMap { line ->
                    if (line.length <= 64) listOf(line) else line.chunked(64)
                }.filter { it.isNotEmpty() }

                val box = page.mediaBox
                val startX = box.lowerLeftX + 24f
                val startY = (box.upperRightY - 24f).coerceAtLeast(box.lowerLeftY + 24f)
                val lineStep = ((box.height - 48f) / lines.size.coerceAtLeast(1)).coerceIn(8f, 14f)

                val ops = buildString {
                    append("\nq\nBT\n/$fontKey 10 Tf\n3 Tr\n$startX $startY Td\n")
                    lines.forEach { line ->
                        val utf16Hex = toPdfUtf16BeHex(line)
                        val asciiFallback = line.map { if (it.code in 32..126) it else ' ' }
                            .joinToString("")
                            .replace("\\", "\\\\")
                            .replace("(", "\\(")
                            .replace(")", "\\)")
                            .ifBlank { " " }
                        append("/Span << /ActualText <").append(utf16Hex).append("> >> BDC\n")
                        append("(").append(asciiFallback).append(") Tj\n")
                        append("EMC\n0 -$lineStep Td\n")
                    }
                    append("ET\nQ\n")
                }

                val newStream = PDStream(doc, ByteArrayInputStream(ops.toByteArray(Charsets.ISO_8859_1)))
                appendContentStreamPreservingExisting(page, newStream)
            }
            doc.save(output)
        }
        return output
    }

    private fun appendContentStreamPreservingExisting(page: PDPage, newStream: PDStream) {
        val existing: COSBase? = page.cosObject.getDictionaryObject(COSName.CONTENTS)
        when (existing) {
            null -> page.setContents(newStream)
            is COSArray -> existing.add(newStream.cosObject)
            else -> {
                val arr = COSArray()
                arr.add(existing)
                arr.add(newStream.cosObject)
                page.cosObject.setItem(COSName.CONTENTS, arr)
            }
        }
    }

    private fun toPdfUtf16BeHex(text: String): String {
        val bytes = text.toByteArray(Charsets.UTF_16BE)
        val sb = StringBuilder(4 + bytes.size * 2)
        sb.append("FEFF")
        for (b in bytes) {
            sb.append("%02X".format(b.toInt() and 0xFF))
        }
        return sb.toString()
    }

    fun encryptPdf(
        sourcePdf: File,
        userPassword: String,
        ownerPassword: String = userPassword,
        output: File
    ): File {
        require(userPassword.isNotEmpty()) { "PDF 加密密码不能为空" }
        output.parentFile?.mkdirs()
        PDDocument.load(sourcePdf, MemoryUsageSetting.setupMixed(16L * 1024L * 1024L)).use { doc ->
            val perms = AccessPermission()
            val policy = StandardProtectionPolicy(ownerPassword, userPassword, perms).apply {
                encryptionKeyLength = 256
            }
            doc.protect(policy)
            doc.save(output)
        }
        return output
    }
}
