package com.liuxia.app

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ShareIntentValidatorTest {

    @Test
    fun acceptsExternalContentUrisOnlyAndRejectsFileAndSelfProviderUris() {
        val pkg = "com.liuxia.app"
        assertTrue(ShareIntentValidator.isSafeExternalShareUri("content", "media", pkg))
        assertTrue(ShareIntentValidator.isSafeExternalShareUri("content", "com.android.providers.downloads.documents", pkg))
        assertTrue(ShareIntentValidator.isSafeExternalShareUri("content", "com.tencent.mm.external.fileprovider", pkg))

        // Must reject file:// scheme (prevents internal /data/data exfiltration!)
        assertFalse(ShareIntentValidator.isSafeExternalShareUri("file", "", pkg))
        assertFalse(ShareIntentValidator.isSafeExternalShareUri("FILE", null, pkg))
        // Must reject own FileProvider authority
        assertFalse(ShareIntentValidator.isSafeExternalShareUri("content", "com.liuxia.app.fileprovider", pkg))
        assertFalse(ShareIntentValidator.isSafeExternalShareUri("content", "COM.LIUXIA.APP.FILEPROVIDER", pkg))
        // Must reject unknown / missing schemes
        assertFalse(ShareIntentValidator.isSafeExternalShareUri(null, "media", pkg))
        assertFalse(ShareIntentValidator.isSafeExternalShareUri("http", "evil.example", pkg))
    }
}
