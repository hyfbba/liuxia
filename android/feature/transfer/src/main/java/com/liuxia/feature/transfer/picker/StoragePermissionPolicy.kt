package com.liuxia.feature.transfer.picker

import android.os.Build
import android.os.Environment

enum class DocumentBrowseMode {
    FULL_DEVICE_INDEX,
    FALLBACK_TO_SAF_PICKER
}

object StoragePermissionPolicy {
    fun resolveDocumentBrowseMode(sdkInt: Int, hasAllFilesAccess: Boolean): DocumentBrowseMode {
        return if (sdkInt >= 30 && !hasAllFilesAccess) {
            DocumentBrowseMode.FALLBACK_TO_SAF_PICKER
        } else {
            DocumentBrowseMode.FULL_DEVICE_INDEX
        }
    }

    fun currentDeviceBrowseMode(): DocumentBrowseMode {
        val granted = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            Environment.isExternalStorageManager()
        } else {
            true
        }
        return resolveDocumentBrowseMode(Build.VERSION.SDK_INT, granted)
    }
}
