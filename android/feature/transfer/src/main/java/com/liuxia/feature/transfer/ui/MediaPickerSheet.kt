package com.liuxia.feature.transfer.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import com.liuxia.core.common.SafeFileNames
import com.liuxia.feature.transfer.picker.DeviceMediaRepository
import com.liuxia.feature.transfer.picker.DocumentBrowseMode
import com.liuxia.feature.transfer.picker.PickerCategory
import com.liuxia.feature.transfer.picker.SelectableDeviceItem
import com.liuxia.feature.transfer.picker.StoragePermissionPolicy

@Composable
fun DeviceContentPickerPanel(
    onSendItems: (List<SelectableDeviceItem>) -> Unit,
    onOpenSystemSafPicker: () -> Unit,
    onRequestAllFilesAccess: () -> Unit,
    modifier: Modifier = Modifier
) {
    val context = LocalContext.current
    val repo = remember(context) { DeviceMediaRepository(context) }
    var activeCategory by remember { mutableStateOf(PickerCategory.PHOTOS) }
    var items by remember { mutableStateOf<List<SelectableDeviceItem>>(emptyList()) }
    val selected = remember { mutableStateListOf<SelectableDeviceItem>() }

    LaunchedEffect(activeCategory) {
        items = repo.loadCategory(activeCategory)
    }

    Column(modifier = modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            items(PickerCategory.entries) { cat ->
                FilterChip(
                    selected = activeCategory == cat,
                    onClick = { activeCategory = cat },
                    label = { Text(cat.label) }
                )
            }
        }

        if (activeCategory == PickerCategory.DOCUMENTS &&
            StoragePermissionPolicy.currentDeviceBrowseMode() == DocumentBrowseMode.FALLBACK_TO_SAF_PICKER
        ) {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(
                    "未开启全盘文件访问权限，可直接调用系统文件选择器或按需授权完整索引。",
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    Button(onClick = onOpenSystemSafPicker) { Text("系统文件多选") }
                    OutlinedButton(onClick = onRequestAllFilesAccess) { Text("授权完整文档索引") }
                }
            }
        } else if (items.isEmpty()) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    "该分类暂未扫描到文件，可点右侧直接选取系统文件",
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.weight(1f)
                )
                OutlinedButton(onClick = onOpenSystemSafPicker) { Text("任意文件") }
            }
        } else {
            LazyColumn(
                modifier = Modifier.heightIn(max = 220.dp),
                verticalArrangement = Arrangement.spacedBy(4.dp)
            ) {
                items(items, key = { it.id }) { item ->
                    val isChecked = selected.any { it.id == item.id }
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable {
                                if (isChecked) selected.removeAll { it.id == item.id }
                                else selected.add(item)
                            }
                            .padding(vertical = 4.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Checkbox(
                            checked = isChecked,
                            onCheckedChange = {
                                if (it) selected.add(item) else selected.removeAll { s -> s.id == item.id }
                            }
                        )
                        Column(modifier = Modifier.weight(1f)) {
                            Text(item.name, maxLines = 1, style = MaterialTheme.typography.bodyMedium)
                            val detail = buildString {
                                append(SafeFileNames.formatBytes(item.sizeBytes))
                                if (item.subtitle.isNotBlank()) append(" · ${item.subtitle}")
                            }
                            Text(detail, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                    }
                }
            }
        }

        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(10.dp)
        ) {
            OutlinedButton(
                onClick = onOpenSystemSafPicker,
                modifier = Modifier.weight(1f)
            ) {
                Text("选取任意文件")
            }
            Button(
                onClick = {
                    val payload = selected.toList()
                    selected.clear()
                    onSendItems(payload)
                },
                enabled = selected.isNotEmpty(),
                modifier = Modifier.weight(1f)
            ) {
                Text("发送已选（${selected.size}）")
            }
        }
    }
}
