package com.liuxia.feature.transfer.ui

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.drawable.BitmapDrawable
import android.net.Uri
import android.os.Build
import android.util.Size
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.Send
import androidx.compose.material.icons.rounded.Android
import androidx.compose.material.icons.rounded.AudioFile
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.Description
import androidx.compose.material.icons.rounded.FolderOpen
import androidx.compose.material.icons.rounded.Image
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material.icons.rounded.VideoFile
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.liuxia.core.common.SafeFileNames
import com.liuxia.core.ui.LiuxiaChoicePill
import com.liuxia.core.ui.LiuxiaOutlineButton
import com.liuxia.core.ui.LiuxiaPrimaryButton
import com.liuxia.core.ui.LiuxiaTextField
import com.liuxia.feature.transfer.picker.DeviceMediaRepository
import com.liuxia.feature.transfer.picker.DocumentBrowseMode
import com.liuxia.feature.transfer.picker.PickerCategory
import com.liuxia.feature.transfer.picker.SelectableDeviceItem
import com.liuxia.feature.transfer.picker.StoragePermissionPolicy
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

@Composable
fun DeviceContentPickerPanel(
    onSendItems: (List<SelectableDeviceItem>) -> Boolean,
    onOpenSystemSafPicker: () -> Unit,
    onRequestAllFilesAccess: () -> Unit,
    modifier: Modifier = Modifier,
    refreshTick: Int = 0
) {
    val context = LocalContext.current
    val repo = remember(context) { DeviceMediaRepository(context) }
    var activeCategory by remember { mutableStateOf(PickerCategory.PHOTOS) }
    var manualTick by remember { mutableStateOf(0) }
    var isLoading by remember { mutableStateOf(false) }
    var items by remember { mutableStateOf<List<SelectableDeviceItem>>(emptyList()) }
    var searchQuery by remember { mutableStateOf("") }
    val selected = remember { mutableStateListOf<SelectableDeviceItem>() }

    LaunchedEffect(activeCategory, refreshTick, manualTick) {
        isLoading = true
        items = repo.loadCategory(activeCategory)
        isLoading = false
    }

    val filteredItems = remember(items, searchQuery) {
        val q = searchQuery.trim()
        if (q.isEmpty()) items
        else items.filter { it.name.contains(q, ignoreCase = true) || it.subtitle.contains(q, ignoreCase = true) }
    }

    Column(modifier = modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            items(PickerCategory.entries) { cat ->
                LiuxiaChoicePill(
                    label = cat.label,
                    selected = activeCategory == cat,
                    onClick = {
                        if (activeCategory != cat) {
                            activeCategory = cat
                            searchQuery = ""
                        }
                    }
                )
            }
        }

        if (items.size > 6) {
            LiuxiaTextField(
                value = searchQuery,
                onValueChange = { searchQuery = it },
                placeholder = "搜索当前分类文件名或应用名...",
                trailingIcon = {
                    Icon(
                        imageVector = Icons.Rounded.Search,
                        contentDescription = null,
                        tint = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                }
            )
        }

        if (activeCategory == PickerCategory.DOCUMENTS &&
            StoragePermissionPolicy.currentDeviceBrowseMode() == DocumentBrowseMode.FALLBACK_TO_SAF_PICKER
        ) {
            Surface(
                shape = RoundedCornerShape(16.dp),
                color = MaterialTheme.colorScheme.surfaceContainer
            ) {
                Column(
                    modifier = Modifier.padding(14.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp)
                ) {
                    Text(
                        "可直接调用系统文件选择器多选发送，或按需授予完整文档索引权限。",
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                    Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        LiuxiaPrimaryButton(
                            text = "系统文件多选",
                            icon = Icons.Rounded.FolderOpen,
                            onClick = onOpenSystemSafPicker,
                            modifier = Modifier.weight(1f)
                        )
                        LiuxiaOutlineButton(
                            text = "授权文档索引",
                            onClick = onRequestAllFilesAccess,
                            modifier = Modifier.weight(1f)
                        )
                    }
                }
            }
        } else if (isLoading && items.isEmpty()) {
            Surface(
                shape = RoundedCornerShape(16.dp),
                color = MaterialTheme.colorScheme.surfaceContainer
            ) {
                Text(
                    text = "正在扫描${activeCategory.label}...",
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 14.dp, vertical = 16.dp)
                )
            }
        } else if (filteredItems.isEmpty()) {
            Surface(
                shape = RoundedCornerShape(16.dp),
                color = MaterialTheme.colorScheme.surfaceContainer
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 14.dp, vertical = 14.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        text = if (searchQuery.isNotBlank()) "未找到匹配项" else "该分类暂未扫描到内容，授予权限后可点刷新或直接选文件",
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier
                            .weight(1f)
                            .padding(end = 10.dp)
                    )
                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        LiuxiaOutlineButton(text = "刷新", icon = Icons.Rounded.Refresh, onClick = { manualTick++ })
                        LiuxiaOutlineButton(text = "选文件", onClick = onOpenSystemSafPicker)
                    }
                }
            }
        } else {
            if (selected.isNotEmpty()) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        text = "已勾选 ${selected.size} 项（${SafeFileNames.formatBytes(selected.sumOf { it.sizeBytes })}）",
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.secondary
                    )
                    TextButton(onClick = { selected.clear() }) {
                        Text("清空已选", color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
            }

            LazyColumn(
                modifier = Modifier.heightIn(max = 264.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                items(filteredItems, key = { it.id }) { item ->
                    val isChecked = selected.any { it.id == item.id }
                    DeviceItemRow(
                        item = item,
                        checked = isChecked,
                        onToggle = {
                            if (isChecked) selected.removeAll { it.id == item.id }
                            else selected.add(item)
                        }
                    )
                }
            }
        }

        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(10.dp)
        ) {
            LiuxiaOutlineButton(
                text = "选取任意文件",
                icon = Icons.Rounded.FolderOpen,
                onClick = onOpenSystemSafPicker,
                modifier = Modifier.weight(1f)
            )
            LiuxiaPrimaryButton(
                text = if (selected.isEmpty()) "请先勾选文件" else "发送已选（${selected.size}）",
                icon = Icons.AutoMirrored.Rounded.Send,
                enabled = selected.isNotEmpty(),
                onClick = {
                    val payload = selected.toList()
                    if (onSendItems(payload)) {
                        selected.clear()
                    }
                },
                modifier = Modifier.weight(1f)
            )
        }
    }
}

@Composable
private fun DeviceItemRow(
    item: SelectableDeviceItem,
    checked: Boolean,
    onToggle: () -> Unit
) {
    val context = LocalContext.current
    val thumbnail by produceState<Bitmap?>(initialValue = null, key1 = item.id) {
        value = loadItemThumbnail(context, item)
    }

    val rowBg = if (checked) {
        MaterialTheme.colorScheme.secondaryContainer.copy(alpha = 0.65f)
    } else {
        MaterialTheme.colorScheme.surfaceContainer
    }
    val rowBorder = if (checked) {
        MaterialTheme.colorScheme.secondary.copy(alpha = 0.45f)
    } else {
        Color.Transparent
    }

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(14.dp))
            .background(rowBg)
            .border(1.dp, rowBorder, RoundedCornerShape(14.dp))
            .clickable(onClick = onToggle)
            .padding(horizontal = 10.dp, vertical = 9.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        // Real thumbnail or app icon or clean category emblem
        Box(
            modifier = Modifier
                .size(44.dp)
                .clip(RoundedCornerShape(11.dp))
                .background(MaterialTheme.colorScheme.surface),
            contentAlignment = Alignment.Center
        ) {
            if (thumbnail != null) {
                Image(
                    bitmap = thumbnail!!.asImageBitmap(),
                    contentDescription = null,
                    contentScale = if (item.category == PickerCategory.APPS) ContentScale.Fit else ContentScale.Crop,
                    modifier = Modifier.size(if (item.category == PickerCategory.APPS) 34.dp else 44.dp)
                )
            } else {
                val fallbackIcon = when (item.category) {
                    PickerCategory.PHOTOS -> Icons.Rounded.Image
                    PickerCategory.VIDEOS -> Icons.Rounded.VideoFile
                    PickerCategory.AUDIO -> Icons.Rounded.AudioFile
                    PickerCategory.DOCUMENTS -> Icons.Rounded.Description
                    PickerCategory.APPS -> Icons.Rounded.Android
                }
                Icon(
                    imageVector = fallbackIcon,
                    contentDescription = null,
                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.size(21.dp)
                )
            }
        }

        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(
                text = item.name,
                style = MaterialTheme.typography.bodyMedium,
                fontWeight = FontWeight.Medium,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
            Text(
                text = if (item.subtitle.isNotBlank()) {
                    "${SafeFileNames.formatBytes(item.sizeBytes)} · ${item.subtitle}"
                } else {
                    SafeFileNames.formatBytes(item.sizeBytes)
                },
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
        }

        // Tactile selection circle
        Box(
            modifier = Modifier
                .size(22.dp)
                .clip(CircleShape)
                .background(
                    if (checked) MaterialTheme.colorScheme.primary else Color.Transparent
                )
                .border(
                    width = 1.5.dp,
                    color = if (checked) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outlineVariant,
                    shape = CircleShape
                ),
            contentAlignment = Alignment.Center
        ) {
            if (checked) {
                Icon(
                    imageVector = Icons.Rounded.Check,
                    contentDescription = "已选中",
                    tint = MaterialTheme.colorScheme.onPrimary,
                    modifier = Modifier.size(14.dp)
                )
            }
        }
    }
}

private suspend fun loadItemThumbnail(context: Context, item: SelectableDeviceItem): Bitmap? =
    withContext(Dispatchers.IO) {
        runCatching {
            when (item.category) {
                PickerCategory.PHOTOS, PickerCategory.VIDEOS -> {
                    val uri = item.uri ?: return@runCatching null
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                        context.contentResolver.loadThumbnail(uri, Size(128, 128), null)
                    } else if (item.category == PickerCategory.PHOTOS) {
                        decodeSmallUri(context, uri)
                    } else {
                        null
                    }
                }
                PickerCategory.APPS -> {
                    val pkg = item.id.removePrefix("APK_")
                    val drawable = context.packageManager.getApplicationIcon(pkg)
                    if (drawable is BitmapDrawable && drawable.bitmap != null) {
                        drawable.bitmap
                    } else {
                        val bmp = Bitmap.createBitmap(96, 96, Bitmap.Config.ARGB_8888)
                        val canvas = Canvas(bmp)
                        drawable.setBounds(0, 0, canvas.width, canvas.height)
                        drawable.draw(canvas)
                        bmp
                    }
                }
                else -> null
            }
        }.getOrNull()
    }

private fun decodeSmallUri(context: Context, uri: Uri): Bitmap? {
    val opts = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    context.contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, opts) }
    var sample = 1
    while (opts.outWidth / sample > 160 || opts.outHeight / sample > 160) sample *= 2
    val loadOpts = BitmapFactory.Options().apply { inSampleSize = sample }
    return context.contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, loadOpts) }
}
