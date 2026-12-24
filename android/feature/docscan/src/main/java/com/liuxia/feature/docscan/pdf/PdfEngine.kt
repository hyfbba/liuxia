package com.liuxia.feature.docscan.pdf

import android.graphics.Bitmap
import com.tom_roush.pdfbox.android.PDFBoxResourceLoader
import com.tom_roush.pdfbox.cos.COSDictionary
import com.tom_roush.pdfbox.cos.COSName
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
        PDDocument.load(pdfFile, password).use { doc ->
            return doc.numberOfPages
        }
    }

    fun mergePdfs(sources: List<File>, output: File): File {
        require(sources.isNotEmpty()) { "至少需要 1 个 PDF 文件" }
        output.parentFile?.mkdirs()
        val merger = PDFMergerUtility()
        sources.forEach { merger.addSource(it) }
        merger.destinationFileName = output.absolutePath
        merger.mergeDocuments(null)
        return output
    }

    fun splitPdf(source: File, startPage1Based: Int, endPage1Based: Int, output: File): File {
        output.parentFile?.mkdirs()
        PDDocument.load(source).use { src ->
            val total = src.numberOfPages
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
        PDDocument.load(source).use { src ->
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
                val page = PDPage(PDRectangle(bmp.width.toFloat(), bmp.height.toFloat()))
                doc.addPage(page)
                val img = JPEGFactory.createFromImage(doc, bmp, jpegQuality.coerceIn(0.2f, 0.95f))
                PDPageContentStream(doc, page).use { cs ->
                    cs.drawImage(img, 0f, 0f, bmp.width.toFloat(), bmp.height.toFloat())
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
        PDDocument.load(sourcePdf).use { doc ->
            val page = doc.getPage(pageIndexZeroBased.coerceIn(0, doc.numberOfPages - 1))
            val box = page.mediaBox
            val drawW = box.width * widthRatio.coerceIn(0.1f, 0.6f)
            val drawH = drawW * (signatureBitmap.height.toFloat() / signatureBitmap.width.coerceAtLeast(1))
            val drawX = box.width * normX.coerceIn(0f, 0.9f)
            val drawY = box.height * (1f - normY.coerceIn(0.1f, 1f))
            val img = LosslessFactory.createFromImage(doc, signatureBitmap)
            PDPageContentStream(doc, page, PDPageContentStream.AppendMode.APPEND, true, true).use { cs ->
                cs.drawImage(img, drawX, drawY, drawW, drawH)
            }
            doc.save(output)
        }
        return output
    }

    /**
     * Writes an invisible selectable/searchable text layer onto specified PDF pages (Dual-layer PDF).
     */
    fun appendSearchableTextLayer(
        sourcePdf: File,
        pageTexts: Map<Int, String>,
        output: File
    ): File {
        output.parentFile?.mkdirs()
        PDDocument.load(sourcePdf).use { doc ->
            for ((pageIdx, text) in pageTexts) {
                if (pageIdx !in 0 until doc.numberOfPages || text.isBlank()) continue
                val page = doc.getPage(pageIdx)
                val safeAscii = text.map { if (it.code in 32..126) it else ' ' }.joinToString("")
                if (PDFBoxResourceLoader.isReady()) {
                    PDPageContentStream(doc, page, PDPageContentStream.AppendMode.APPEND, true, true).use { cs ->
                        cs.beginText()
                        cs.setRenderingMode(RenderingMode.NEITHER)
                        cs.setFont(PDType1Font.HELVETICA, 10f)
                        cs.newLineAtOffset(24f, 24f)
                        safeAscii.chunked(96).forEach { line ->
                            cs.showText(line)
                            cs.newLineAtOffset(0f, -12f)
                        }
                        cs.endText()
                    }
                } else {
                    // Asset-free standard PDF Type1 Helvetica text layer (PDF 1.4 spec built-in font)
                    val resources = page.resources ?: PDResources().also { page.resources = it }
                    val fontDict = COSDictionary().apply {
                        setItem(COSName.TYPE, COSName.FONT)
                        setItem(COSName.SUBTYPE, COSName.TYPE1)
                        setItem(COSName.BASE_FONT, COSName.getPDFName("Helvetica"))
                    }
                    val fonts = resources.cosObject.getCOSDictionary(COSName.FONT)
                        ?: COSDictionary().also { resources.cosObject.setItem(COSName.FONT, it) }
                    fonts.setItem(COSName.getPDFName("F1"), fontDict)

                    val escaped = safeAscii.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")
                    val ops = buildString {
                        append("BT\n/F1 10 Tf\n3 Tr\n24 24 Td\n")
                        escaped.chunked(96).forEach { line ->
                            append("(").append(line).append(") Tj\n0 -12 Td\n")
                        }
                        append("ET\n")
                    }
                    val stream = PDStream(doc, ByteArrayInputStream(ops.toByteArray(Charsets.ISO_8859_1)))
                    page.setContents(stream)
                }
            }
            doc.save(output)
        }
        return output
    }

    fun encryptPdf(
        sourcePdf: File,
        userPassword: String,
        ownerPassword: String = userPassword,
        output: File
    ): File {
        require(userPassword.isNotEmpty()) { "PDF 加密密码不能为空" }
        output.parentFile?.mkdirs()
        PDDocument.load(sourcePdf).use { doc ->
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
