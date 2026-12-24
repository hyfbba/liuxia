package com.liuxia.feature.transfer

import com.liuxia.feature.transfer.picker.DocumentBrowseMode
import com.liuxia.feature.transfer.picker.StoragePermissionPolicy
import org.junit.Assert.assertEquals
import org.junit.Test

class StoragePermissionFallbackTest {

    @Test
    fun deniedAllFilesAccessFallsBackCleanlyToSafPickerInsteadOfCrashing() {
        assertEquals(
            DocumentBrowseMode.FALLBACK_TO_SAF_PICKER,
            StoragePermissionPolicy.resolveDocumentBrowseMode(sdkInt = 35, hasAllFilesAccess = false)
        )
        assertEquals(
            DocumentBrowseMode.FULL_DEVICE_INDEX,
            StoragePermissionPolicy.resolveDocumentBrowseMode(sdkInt = 35, hasAllFilesAccess = true)
        )
        assertEquals(
            DocumentBrowseMode.FULL_DEVICE_INDEX,
            StoragePermissionPolicy.resolveDocumentBrowseMode(sdkInt = 29, hasAllFilesAccess = false)
        )
    }
}
