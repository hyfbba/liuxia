package com.liuxia.feature.docscan

import com.liuxia.feature.docscan.pdf.PdfEngine
import com.tom_roush.pdfbox.pdmodel.PDDocument
import com.tom_roush.pdfbox.pdmodel.PDPage
import com.tom_roush.pdfbox.text.PDFTextStripper
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

class PdfEngineTest {

    @get:Rule
    val tempFolder = TemporaryFolder()

    private fun createBlankPdf(name: String, pages: Int): File {
        val file = tempFolder.newFile(name)
        PDDocument().use { doc ->
            repeat(pages) { doc.addPage(PDPage()) }
            doc.save(file)
        }
        return file
    }

    @Test
    fun mergeSplitReorderEncryptAndSearchableTextLayerWorkEndToEnd() {
        val pdfA = createBlankPdf("a.pdf", 2)
        val pdfB = createBlankPdf("b.pdf", 3)

        val merged = File(tempFolder.root, "merged.pdf")
        PdfEngine.mergePdfs(listOf(pdfA, pdfB), merged)
        assertEquals(5, PdfEngine.pageCount(merged))

        val split = File(tempFolder.root, "split.pdf")
        PdfEngine.splitPdf(merged, startPage1Based = 2, endPage1Based = 4, output = split)
        assertEquals(3, PdfEngine.pageCount(split))

        val reordered = File(tempFolder.root, "reordered.pdf")
        PdfEngine.reorderPages(split, newOrderZeroBased = listOf(2, 0), output = reordered)
        assertEquals(2, PdfEngine.pageCount(reordered))

        // Searchable text layer PDF
        val searchable = File(tempFolder.root, "searchable.pdf")
        PdfEngine.appendSearchableTextLayer(
            sourcePdf = reordered,
            pageTexts = mapOf(0 to "LiuXia Open Source Searchable PDF"),
            output = searchable
        )
        PDDocument.load(searchable).use { doc ->
            val streamBytes = doc.getPage(0).contents.use { it.readBytes() }
            val streamContent = String(streamBytes, Charsets.ISO_8859_1)
            assertTrue("expected invisible text layer ops, got: $streamContent", streamContent.contains("LiuXia Open Source"))
            assertTrue("expected invisible rendering mode 3 Tr", streamContent.contains("3 Tr"))
        }

        // AES-256 encryption & decryption
        val encrypted = File(tempFolder.root, "protected.pdf")
        PdfEngine.encryptPdf(searchable, userPassword = "PdfPass!2026", output = encrypted)

        var rejectedWithoutPass = false
        try {
            PDDocument.load(encrypted).use { }
        } catch (_: Throwable) {
            rejectedWithoutPass = true
        }
        assertTrue("encrypted PDF must reject opening without password", rejectedWithoutPass)

        PDDocument.load(encrypted, "PdfPass!2026").use { doc ->
            assertEquals(2, doc.numberOfPages)
        }
    }

    @Test
    fun appendSearchableTextLayerPreservesExistingPageContentAndCjkUnicodeText() {
        val basePdf = tempFolder.newFile("with_image_ops.pdf")
        PDDocument().use { doc ->
            val page = PDPage()
            doc.addPage(page)
            // Write a synthetic existing page content stream (representing scanned image draw ops)
            val markerStream = com.tom_roush.pdfbox.pdmodel.common.PDStream(
                doc,
                java.io.ByteArrayInputStream("q 100 0 0 100 0 0 cm /Im0 Do Q\n".toByteArray(Charsets.ISO_8859_1))
            )
            page.setContents(markerStream)
            doc.save(basePdf)
        }

        val outPdf = File(tempFolder.root, "dual_layer_cjk.pdf")
        PdfEngine.appendSearchableTextLayer(
            sourcePdf = basePdf,
            pageTexts = mapOf(0 to "流匣合同编号2026"),
            output = outPdf
        )

        PDDocument.load(outPdf).use { doc ->
            val combined = doc.getPage(0).contents.use { String(it.readBytes(), Charsets.ISO_8859_1) }
            assertTrue("existing page image draw ops MUST be preserved, got: $combined", combined.contains("/Im0 Do"))
            assertTrue("Chinese text must be preserved as UTF-16BE ActualText, got: $combined", combined.contains("/ActualText <FEFF6D4153235408540C7F1653F70032003000320036>"))
        }
    }
}
