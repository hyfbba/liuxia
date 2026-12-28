package com.liuxia.core.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Campaign
import androidx.compose.material.icons.rounded.ChevronRight
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.NotificationsActive
import androidx.compose.material.icons.rounded.WarningAmber
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.kyant.shapes.Capsule
import com.kyant.shapes.RoundedCornerStyle
import com.kyant.shapes.RoundedRectangle

data class LiuxiaAnnouncementItem(
    val id: Long,
    val title: String,
    val content: String,
    val level: String = "info",
    val targetVersion: String = "",
    val updatedAt: String = ""
)

private val AnnouncementCardShape = RoundedRectangle(20.dp, RoundedCornerStyle.Continuous)
private val AnnouncementModalShape = RoundedRectangle(26.dp, RoundedCornerStyle.Continuous)
private val AnnouncementPillShape = Capsule(RoundedCornerStyle.Continuous)

@Composable
private fun announcementLevelStyle(level: String): Triple<String, Color, Color> {
    val isDark = LocalLiuxiaDarkTheme.current
    return when (level.lowercase()) {
        "urgent" -> Triple(
            "紧急维护",
            if (isDark) Color(0xFFF87171) else LiuxiaColors.Danger,
            if (isDark) Color(0x2EF87171) else Color(0xFFFEF2F2)
        )
        "warning" -> Triple(
            "重要提醒",
            if (isDark) Color(0xFFFBBF24) else LiuxiaColors.Warning,
            if (isDark) Color(0x2AFBBF24) else Color(0xFFFFFBEB)
        )
        else -> Triple(
            "官方公告",
            if (isDark) Color(0xFF5EEAD4) else Color(0xFF0F766E),
            if (isDark) Color(0x260F766E) else Color(0xFFF0FDFA)
        )
    }
}

private fun formatAnnouncementTime(raw: String): String {
    val clean = raw.trim()
    if (clean.isEmpty()) return "刚刚实时送达"
    return clean.replace('T', ' ').removeSuffix("Z").take(16)
}

/**
 * Compact Warm-Porcelain / Obsidian editorial announcement banner card with left accent rail,
 * urgency pill, unread count badge, and tap-to-open rich announcement reader sheet.
 */
@Composable
fun LiuxiaAnnouncementBanner(
    announcements: List<LiuxiaAnnouncementItem>,
    onClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    val top = announcements.firstOrNull() ?: return
    val (levelLabel, fgColor, tintBg) = announcementLevelStyle(top.level)

    Surface(
        modifier = modifier
            .fillMaxWidth()
            .clip(AnnouncementCardShape)
            .clickable(onClick = onClick),
        shape = AnnouncementCardShape,
        color = MaterialTheme.colorScheme.surface,
        border = BorderStroke(0.85.dp, fgColor.copy(alpha = 0.24f))
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .height(IntrinsicSize.Min),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Box(
                modifier = Modifier
                    .width(4.dp)
                    .fillMaxHeight()
                    .background(fgColor)
            )
            Column(
                modifier = Modifier
                    .weight(1f)
                    .padding(horizontal = 14.dp, vertical = 12.dp),
                verticalArrangement = Arrangement.spacedBy(5.dp)
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Surface(
                        shape = AnnouncementPillShape,
                        color = tintBg
                    ) {
                        Row(
                            modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(5.dp)
                        ) {
                            Box(
                                modifier = Modifier
                                    .size(6.dp)
                                    .clip(CircleShape)
                                    .background(fgColor)
                            )
                            Text(
                                text = levelLabel,
                                color = fgColor,
                                fontSize = 11.sp,
                                fontWeight = FontWeight.SemiBold
                            )
                        }
                    }

                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(2.dp)
                    ) {
                        Text(
                            text = if (announcements.size > 1) "共 ${announcements.size} 条 · 查看" else "查看全文",
                            style = MaterialTheme.typography.labelMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            fontSize = 11.5.sp
                        )
                        Icon(
                            imageVector = Icons.Rounded.ChevronRight,
                            contentDescription = null,
                            tint = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.size(16.dp)
                        )
                    }
                }

                Text(
                    text = top.title.ifBlank { levelLabel },
                    style = MaterialTheme.typography.titleMedium,
                    color = MaterialTheme.colorScheme.onSurface,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )

                Text(
                    text = top.content,
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis
                )
            }
        }
    }
}

/**
 * Redesigned editorial announcement modal dialog with G2-continuous 26dp corners, severity header band,
 * multi-announcement reader, live badge, and crisp tactile CTA.
 */
@Composable
fun LiuxiaAnnouncementSheetDialog(
    announcements: List<LiuxiaAnnouncementItem>,
    onDismiss: () -> Unit
) {
    val primary = announcements.firstOrNull() ?: return
    val (levelLabel, fgColor, tintBg) = announcementLevelStyle(primary.level)
    val iconVec = when (primary.level.lowercase()) {
        "urgent" -> Icons.Rounded.WarningAmber
        "warning" -> Icons.Rounded.NotificationsActive
        else -> Icons.Rounded.Campaign
    }

    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(usePlatformDefaultWidth = false)
    ) {
        Surface(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 20.dp),
            shape = AnnouncementModalShape,
            color = MaterialTheme.colorScheme.surface,
            tonalElevation = 0.dp,
            shadowElevation = 24.dp,
            border = BorderStroke(0.85.dp, MaterialTheme.colorScheme.outline)
        ) {
            Column(modifier = Modifier.fillMaxWidth()) {
                // Tonal Editorial Header Band
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(tintBg)
                        .padding(start = 18.dp, end = 10.dp, top = 14.dp, bottom = 14.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(12.dp)
                ) {
                    Box(
                        modifier = Modifier
                            .size(38.dp)
                            .clip(RoundedRectangle(12.dp, RoundedCornerStyle.Continuous))
                            .background(fgColor.copy(alpha = 0.14f)),
                        contentAlignment = Alignment.Center
                    ) {
                        Icon(
                            imageVector = iconVec,
                            contentDescription = null,
                            tint = fgColor,
                            modifier = Modifier.size(20.dp)
                        )
                    }
                    Column(
                        modifier = Modifier.weight(1f),
                        verticalArrangement = Arrangement.spacedBy(2.dp)
                    ) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp)
                        ) {
                            Text(
                                text = levelLabel,
                                color = fgColor,
                                fontSize = 12.sp,
                                fontWeight = FontWeight.Bold
                            )
                            Text(
                                text = "· 实时推送",
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                fontSize = 11.5.sp
                            )
                        }
                        Text(
                            text = if (announcements.size > 1) "流匣官方通告（${announcements.size} 条）" else "流匣官方通告",
                            style = MaterialTheme.typography.titleMedium,
                            color = MaterialTheme.colorScheme.onSurface
                        )
                    }
                    IconButton(onClick = onDismiss) {
                        Icon(
                            imageVector = Icons.Rounded.Close,
                            contentDescription = "关闭公告",
                            tint = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.size(20.dp)
                        )
                    }
                }

                HorizontalDivider(thickness = 0.75.dp, color = MaterialTheme.colorScheme.outline)

                // Scrollable Editorial Content Body
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(max = 390.dp)
                        .verticalScroll(rememberScrollState())
                        .padding(horizontal = 18.dp, vertical = 16.dp),
                    verticalArrangement = Arrangement.spacedBy(14.dp)
                ) {
                    announcements.forEachIndexed { idx, notice ->
                        val (nLabel, nFg, nTint) = announcementLevelStyle(notice.level)
                        if (idx > 0) {
                            HorizontalDivider(thickness = 0.6.dp, color = MaterialTheme.colorScheme.outline)
                        }
                        Column(verticalArrangement = Arrangement.spacedBy(7.dp)) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Surface(shape = AnnouncementPillShape, color = nTint) {
                                    Text(
                                        text = nLabel,
                                        color = nFg,
                                        fontSize = 11.sp,
                                        fontWeight = FontWeight.SemiBold,
                                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 2.dp)
                                    )
                                }
                                Text(
                                    text = formatAnnouncementTime(notice.updatedAt),
                                    style = MaterialTheme.typography.labelMedium,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    fontSize = 11.sp
                                )
                            }
                            Text(
                                text = notice.title.ifBlank { nLabel },
                                style = MaterialTheme.typography.titleLarge,
                                fontSize = 17.sp,
                                color = MaterialTheme.colorScheme.onSurface
                            )
                            Text(
                                text = notice.content,
                                style = MaterialTheme.typography.bodyLarge,
                                fontSize = 14.5.sp,
                                lineHeight = 22.sp,
                                color = MaterialTheme.colorScheme.onSurfaceVariant
                            )
                        }
                    }
                }

                HorizontalDivider(thickness = 0.75.dp, color = MaterialTheme.colorScheme.outline)

                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 18.dp, vertical = 12.dp),
                    horizontalArrangement = Arrangement.End,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    LiuxiaPrimaryButton(
                        text = "我知道了",
                        onClick = onDismiss,
                        modifier = Modifier.fillMaxWidth()
                    )
                }
            }
        }
    }
}
