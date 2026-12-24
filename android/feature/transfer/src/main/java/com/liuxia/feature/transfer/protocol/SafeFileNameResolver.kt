package com.liuxia.feature.transfer.protocol

import com.liuxia.core.common.SafeFileNames

object SafeFileNameResolver {
    fun sanitize(raw: String): String = SafeFileNames.sanitize(raw)
    fun resolveUnique(raw: String, existing: Set<String>): String = SafeFileNames.resolveUnique(raw, existing)
}
