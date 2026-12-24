package com.liuxia.feature.transfer

import com.liuxia.feature.transfer.protocol.SafeFileNameResolver
import org.junit.Assert.assertEquals
import org.junit.Test

class SafeFileNameResolverTest {

    @Test
    fun stripsTraversalAndDisambiguatesDuplicateNames() {
        assertEquals("合同(终版)#1.pdf", SafeFileNameResolver.sanitize("../合同(终版)#1.pdf"))
        assertEquals("c__.png", SafeFileNameResolver.sanitize("a/b\\c:*.png"))

        val existing = mutableSetOf("合同(终版)#1.pdf")
        val first = SafeFileNameResolver.resolveUnique("../合同(终版)#1.pdf", existing)
        assertEquals("合同(终版)#1 (1).pdf", first)
        existing.add(first)

        val second = SafeFileNameResolver.resolveUnique("合同(终版)#1.pdf", existing)
        assertEquals("合同(终版)#1 (2).pdf", second)
    }
}
