package com.liuxia.core.ui

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.animateContentSize
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.KeyboardArrowDown
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.kyant.shapes.Capsule
import com.kyant.shapes.RoundedCornerStyle
import com.kyant.shapes.RoundedRectangle

object LiuxiaCardDefaults {
    // Authentic Apple G2 curvature-continuous superellipse & capsule shapes (io.github.kyant0:shapes)
    val CardShape = RoundedRectangle(22.dp, RoundedCornerStyle.Continuous)
    val InnerTileShape = RoundedRectangle(16.dp, RoundedCornerStyle.Continuous)
    val InputShape = RoundedRectangle(14.dp, RoundedCornerStyle.Continuous)
    val PillShape = Capsule(RoundedCornerStyle.Continuous)
}

enum class LiuxiaHeroTone {
    OCEAN,
    INDIGO,
    CYAN,
    VIOLET,
    EMERALD
}

/**
 * Editorial screen header with top title + trailing status pill row and full-width subtitle beneath
 * so Chinese subtitles never suffer awkward 2-character orphan wraps.
 */
@Composable
fun LiuxiaPageHeader(
    title: String,
    subtitle: String,
    modifier: Modifier = Modifier,
    trailing: (@Composable () -> Unit)? = null
) {
    Column(
        modifier = modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(4.dp)
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(
                text = title,
                style = MaterialTheme.typography.headlineLarge,
                color = MaterialTheme.colorScheme.onBackground,
                modifier = Modifier
                    .weight(1f)
                    .padding(end = if (trailing != null) 10.dp else 0.dp)
            )
            trailing?.invoke()
        }
        if (subtitle.isNotBlank()) {
            Text(
                text = subtitle,
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.fillMaxWidth()
            )
        }
    }
}

/**
 * Crisp architectural hairline icon tile (zero toy rainbow gradient squircles).
 */
@Composable
fun LiuxiaIconBadge(
    icon: ImageVector,
    tint: Color = Color.Unspecified,
    modifier: Modifier = Modifier,
    sizeDp: Int = 36
) {
    val resolvedGlyphTint = if (tint == Color.Unspecified || tint == LiuxiaColors.Azure || tint == LiuxiaColors.Indigo || tint == LiuxiaColors.Cyan || tint == LiuxiaColors.Violet) {
        MaterialTheme.colorScheme.primary
    } else {
        tint
    }
    Box(
        modifier = modifier
            .size(sizeDp.dp)
            .clip(RoundedCornerShape((sizeDp * 0.28f).dp))
            .background(MaterialTheme.colorScheme.surfaceVariant)
            .border(
                width = 0.75.dp,
                color = MaterialTheme.colorScheme.outline,
                shape = RoundedCornerShape((sizeDp * 0.28f).dp)
            ),
        contentAlignment = Alignment.Center
    ) {
        Icon(
            imageVector = icon,
            contentDescription = null,
            tint = resolvedGlyphTint,
            modifier = Modifier.size((sizeDp * 0.52f).dp)
        )
    }
}

/**
 * Smoothly animated editorial feedback banner with TG spring slide-expand.
 */
@Composable
fun LiuxiaFeedbackBanner(
    text: String?,
    modifier: Modifier = Modifier,
    onDismiss: (() -> Unit)? = null
) {
    AnimatedVisibility(
        visible = !text.isNullOrBlank(),
        enter = fadeIn(tween(180)) + expandVertically(spring(dampingRatio = 0.72f, stiffness = 460f)),
        exit = fadeOut(tween(140)) + shrinkVertically(spring(dampingRatio = 0.82f, stiffness = 480f)),
        modifier = modifier
    ) {
        Surface(
            shape = RoundedCornerShape(16.dp),
            color = MaterialTheme.colorScheme.primaryContainer,
            border = BorderStroke(0.75.dp, MaterialTheme.colorScheme.primary.copy(alpha = 0.16f))
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 14.dp, vertical = 10.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    text = text.orEmpty(),
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onPrimaryContainer,
                    modifier = Modifier.weight(1f)
                )
                if (onDismiss != null) {
                    TextButton(onClick = onDismiss) { Text("好", color = MaterialTheme.colorScheme.primary) }
                }
            }
        }
    }
}

/**
 * Anodized Architectural Hero Card driven dynamically by the active `LiuxiaThemePalette`
 * (zero loud AI-blue/rainbow gradients). Supports optional subtle radar ripple while discovering LAN peers.
 */
@Composable
fun LiuxiaHeroCard(
    modifier: Modifier = Modifier,
    tone: LiuxiaHeroTone = LiuxiaHeroTone.OCEAN,
    showRadarPulse: Boolean = false,
    content: @Composable ColumnScope.() -> Unit
) {
    val isDark = LocalLiuxiaDarkTheme.current
    val palette = LocalLiuxiaPalette.current
    val gradientColors = remember(palette, tone) {
        if (tone == LiuxiaHeroTone.EMERALD) {
            palette.connectedHeroGradient
        } else {
            palette.heroGradient
        }
    }
    val bgBrush = remember(gradientColors) { Brush.linearGradient(gradientColors) }
    val glowColor = gradientColors.first()

    Box(
        modifier = modifier
            .fillMaxWidth()
            .shadow(
                elevation = if (isDark) 14.dp else 16.dp,
                shape = LiuxiaCardDefaults.CardShape,
                ambientColor = glowColor.copy(alpha = if (isDark) 0.36f else 0.18f),
                spotColor = glowColor.copy(alpha = if (isDark) 0.44f else 0.24f)
            )
            .clip(LiuxiaCardDefaults.CardShape)
            .background(bgBrush)
            .border(
                width = 1.dp,
                color = Color.White.copy(alpha = if (isDark) 0.14f else 0.18f),
                shape = LiuxiaCardDefaults.CardShape
            )
            .animateContentSize(spring(dampingRatio = 0.72f, stiffness = 440f))
    ) {
        // Subtle luminous top-right ambient glass orb & optional Telegram-style LAN radar pulse
        if (showRadarPulse) {
            val infinite = rememberInfiniteTransition(label = "tg_radar_pulse")
            val wave1 by infinite.animateFloat(
                initialValue = 0f,
                targetValue = 1f,
                animationSpec = infiniteRepeatable(tween(2400, easing = LinearEasing), RepeatMode.Restart),
                label = "radar_wave_1"
            )
            val wave2 by infinite.animateFloat(
                initialValue = 0.5f,
                targetValue = 1.5f,
                animationSpec = infiniteRepeatable(tween(2400, easing = LinearEasing), RepeatMode.Restart),
                label = "radar_wave_2"
            )
            Canvas(modifier = Modifier.matchParentSize()) {
                val center = Offset(size.width * 0.88f, size.height * 0.26f)
                val maxR = size.maxDimension * 0.55f
                listOf(wave1, wave2 % 1f).forEach { progress ->
                    val r = 24f + maxR * progress
                    val a = (1f - progress) * 0.22f
                    drawCircle(
                        color = Color.White.copy(alpha = a),
                        radius = r,
                        center = center,
                        style = Stroke(width = 2.2f)
                    )
                }
            }
        } else {
            Canvas(modifier = Modifier.matchParentSize()) {
                val center = Offset(size.width * 0.90f, size.height * 0.12f)
                drawCircle(
                    brush = Brush.radialGradient(
                        colors = listOf(Color.White.copy(alpha = 0.18f), Color.Transparent),
                        center = center,
                        radius = size.maxDimension * 0.46f
                    ),
                    radius = size.maxDimension * 0.46f,
                    center = center
                )
            }
        }

        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(20.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
            content = content
        )
    }
}

/**
 * Backward-compatible alias delegating to the luminous `LiuxiaHeroCard`.
 */
@Composable
fun LiuxiaObsidianHeroCard(
    modifier: Modifier = Modifier,
    tone: LiuxiaHeroTone = LiuxiaHeroTone.OCEAN,
    showRadarPulse: Boolean = false,
    content: @Composable ColumnScope.() -> Unit
) {
    LiuxiaHeroCard(
        modifier = modifier,
        tone = tone,
        showRadarPulse = showRadarPulse,
        content = content
    )
}

/**
 * Airy floating porcelain/night card with subtle ambient shadow, colorful squircle icon badge, and TG spring resize.
 */
@Composable
fun LiuxiaSectionCard(
    modifier: Modifier = Modifier,
    title: String? = null,
    subtitle: String? = null,
    leadingIcon: ImageVector? = null,
    iconTint: Color = LiuxiaColors.Azure,
    trailing: (@Composable () -> Unit)? = null,
    containerColor: Color = MaterialTheme.colorScheme.surface,
    content: @Composable ColumnScope.() -> Unit
) {
    val isDark = LocalLiuxiaDarkTheme.current
    Card(
        modifier = modifier
            .fillMaxWidth()
            .shadow(
                elevation = if (isDark) 0.dp else 4.dp,
                shape = LiuxiaCardDefaults.CardShape,
                ambientColor = Color(0xFF0F172A).copy(alpha = 0.04f),
                spotColor = Color(0xFF0F172A).copy(alpha = 0.06f)
            )
            .animateContentSize(spring(dampingRatio = 0.74f, stiffness = 450f)),
        shape = LiuxiaCardDefaults.CardShape,
        colors = CardDefaults.cardColors(containerColor = containerColor),
        border = BorderStroke(0.75.dp, MaterialTheme.colorScheme.outline),
        elevation = CardDefaults.cardElevation(defaultElevation = 0.dp)
    ) {
        Column(
            modifier = Modifier.padding(18.dp),
            verticalArrangement = Arrangement.spacedBy(13.dp)
        ) {
            if (title != null || trailing != null || leadingIcon != null) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    if (leadingIcon != null) {
                        LiuxiaIconBadge(icon = leadingIcon, tint = iconTint, sizeDp = 36)
                    }
                    Column(
                        modifier = Modifier.weight(1f),
                        verticalArrangement = Arrangement.spacedBy(2.dp)
                    ) {
                        if (title != null) {
                            Text(
                                text = title,
                                style = MaterialTheme.typography.titleMedium,
                                color = MaterialTheme.colorScheme.onSurface
                            )
                        }
                        if (subtitle != null) {
                            Text(
                                text = subtitle,
                                style = MaterialTheme.typography.bodyMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant
                            )
                        }
                    }
                    trailing?.invoke()
                }
            }
            content()
        }
    }
}

/**
 * Telegram / iOS grouped settings container with crisp hairline dividers.
 */
@Composable
fun LiuxiaSettingsDivider(modifier: Modifier = Modifier) {
    HorizontalDivider(
        modifier = modifier.padding(start = 48.dp),
        thickness = 0.6.dp,
        color = MaterialTheme.colorScheme.outline
    )
}

/**
 * Interactive expandable guide/settings accordion item with TG elastic spring reveal & rotating chevron.
 */
@Composable
fun LiuxiaExpandableRow(
    title: String,
    summary: String,
    expanded: Boolean,
    onToggle: () -> Unit,
    modifier: Modifier = Modifier,
    leadingIcon: ImageVector? = null,
    iconTint: Color = LiuxiaColors.Azure,
    detailContent: @Composable ColumnScope.() -> Unit
) {
    val view = LocalView.current
    val hapticsEnabled = LocalLiuxiaHapticsEnabled.current
    val chevronAngle by animateFloatAsState(
        targetValue = if (expanded) 180f else 0f,
        animationSpec = spring(dampingRatio = 0.68f, stiffness = 480f),
        label = "expand_chevron_angle"
    )
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val scale by animateFloatAsState(
        targetValue = if (pressed) 0.975f else 1f,
        animationSpec = spring(dampingRatio = 0.62f, stiffness = 540f),
        label = "expand_row_scale"
    )

    Surface(
        modifier = modifier
            .fillMaxWidth()
            .graphicsLayer {
                scaleX = scale
                scaleY = scale
            }
            .clip(LiuxiaCardDefaults.InnerTileShape)
            .clickable(interactionSource = interaction, indication = null) {
                LiuxiaHaptics.tabTick(view, hapticsEnabled)
                onToggle()
            },
        shape = LiuxiaCardDefaults.InnerTileShape,
        color = MaterialTheme.colorScheme.surfaceContainer,
        border = BorderStroke(
            0.8.dp,
            if (expanded) MaterialTheme.colorScheme.primary.copy(alpha = 0.24f) else Color.Transparent
        )
    ) {
        Column(modifier = Modifier.padding(13.dp)) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(12.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                if (leadingIcon != null) {
                    LiuxiaIconBadge(icon = leadingIcon, tint = iconTint, sizeDp = 34)
                }
                Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(title, style = MaterialTheme.typography.titleMedium, fontSize = 14.5.sp)
                    Text(
                        summary,
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                }
                Icon(
                    imageVector = Icons.Rounded.KeyboardArrowDown,
                    contentDescription = if (expanded) "收起" else "展开",
                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier
                        .size(20.dp)
                        .graphicsLayer { rotationZ = chevronAngle }
                )
            }

            AnimatedVisibility(
                visible = expanded,
                enter = fadeIn(tween(180)) + expandVertically(spring(dampingRatio = 0.72f, stiffness = 440f)),
                exit = fadeOut(tween(130)) + shrinkVertically(spring(dampingRatio = 0.82f, stiffness = 480f))
            ) {
                Column(
                    modifier = Modifier.padding(top = 12.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                    content = detailContent
                )
            }
        }
    }
}

/**
 * Primary vibrant TG Azure pill button with crisp elastic press bounce.
 */
@Composable
fun LiuxiaPrimaryButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    icon: ImageVector? = null,
    enabled: Boolean = true,
    onDarkSurface: Boolean = false
) {
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val scale by animateFloatAsState(
        targetValue = if (pressed && enabled) 0.955f else 1f,
        animationSpec = spring(dampingRatio = 0.58f, stiffness = 540f),
        label = "tg_primary_btn_scale"
    )
    val palette = LocalLiuxiaPalette.current
    val container = if (onDarkSurface) Color.White else MaterialTheme.colorScheme.primary
    val content = if (onDarkSurface) palette.heroPrimaryButtonText else MaterialTheme.colorScheme.onPrimary

    Button(
        onClick = onClick,
        enabled = enabled,
        interactionSource = interaction,
        shape = LiuxiaCardDefaults.PillShape,
        colors = ButtonDefaults.buttonColors(
            containerColor = container,
            contentColor = content,
            disabledContainerColor = container.copy(alpha = 0.36f),
            disabledContentColor = content.copy(alpha = 0.7f)
        ),
        contentPadding = PaddingValues(horizontal = 18.dp, vertical = 11.dp),
        modifier = modifier
            .heightIn(min = 44.dp)
            .graphicsLayer {
                scaleX = scale
                scaleY = scale
            }
    ) {
        if (icon != null) {
            Icon(imageVector = icon, contentDescription = null, modifier = Modifier.size(18.dp))
            Spacer(Modifier.width(7.dp))
        }
        Text(text = text, style = MaterialTheme.typography.labelLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

/**
 * Clean translucent/outlined pill button with TG elastic bounce.
 */
@Composable
fun LiuxiaOutlineButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    icon: ImageVector? = null,
    enabled: Boolean = true,
    onDarkSurface: Boolean = false
) {
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val scale by animateFloatAsState(
        targetValue = if (pressed && enabled) 0.96f else 1f,
        animationSpec = spring(dampingRatio = 0.62f, stiffness = 540f),
        label = "tg_outline_btn_scale"
    )
    val container = if (onDarkSurface) Color.White.copy(alpha = 0.16f) else Color.Transparent
    val borderColor = if (onDarkSurface) Color.White.copy(alpha = 0.32f) else MaterialTheme.colorScheme.outlineVariant
    val contentColor = if (onDarkSurface) Color.White else MaterialTheme.colorScheme.onSurface

    OutlinedButton(
        onClick = onClick,
        enabled = enabled,
        interactionSource = interaction,
        shape = LiuxiaCardDefaults.PillShape,
        border = BorderStroke(1.dp, if (enabled) borderColor else borderColor.copy(alpha = 0.4f)),
        colors = ButtonDefaults.outlinedButtonColors(
            containerColor = container,
            contentColor = contentColor
        ),
        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 10.dp),
        modifier = modifier
            .heightIn(min = 44.dp)
            .graphicsLayer {
                scaleX = scale
                scaleY = scale
            }
    ) {
        if (icon != null) {
            Icon(imageVector = icon, contentDescription = null, modifier = Modifier.size(17.dp))
            Spacer(Modifier.width(6.dp))
        }
        Text(text = text, style = MaterialTheme.typography.labelLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

/**
 * Animated pill segmented control with GPU-layer gliding thumb & TG spring.
 */
@Composable
fun LiuxiaSegmentedTabs(
    labels: List<String>,
    selectedIndex: Int,
    onSelect: (Int) -> Unit,
    modifier: Modifier = Modifier
) {
    val isDark = LocalLiuxiaDarkTheme.current
    val view = LocalView.current
    val hapticsEnabled = LocalLiuxiaHapticsEnabled.current
    val density = LocalDensity.current
    val trackColor = MaterialTheme.colorScheme.surfaceVariant
    val thumbColor = if (isDark) MaterialTheme.colorScheme.surfaceContainer else Color.White
    val thumbBorder = if (isDark) Color.White.copy(alpha = 0.14f) else Color.Black.copy(alpha = 0.06f)

    BoxWithConstraints(
        modifier = modifier
            .fillMaxWidth()
            .height(44.dp)
            .clip(CircleShape)
            .background(trackColor)
            .border(0.75.dp, MaterialTheme.colorScheme.outline, CircleShape)
            .padding(4.dp)
    ) {
        val count = labels.size.coerceAtLeast(1)
        val slotWidth = maxWidth / count
        val slotWidthPx = with(density) { slotWidth.toPx() }
        val thumbFraction by animateFloatAsState(
            targetValue = selectedIndex.coerceIn(0, count - 1).toFloat(),
            animationSpec = spring(dampingRatio = 0.68f, stiffness = 460f),
            label = "tg_segmented_thumb"
        )

        Box(
            modifier = Modifier
                .graphicsLayer {
                    translationX = thumbFraction * slotWidthPx
                }
                .width(slotWidth)
                .fillMaxHeight()
                .shadow(
                    elevation = if (isDark) 0.dp else 3.dp,
                    shape = CircleShape,
                    ambientColor = Color.Black.copy(alpha = 0.06f),
                    spotColor = Color.Black.copy(alpha = 0.08f)
                )
                .clip(CircleShape)
                .background(thumbColor)
                .border(0.75.dp, thumbBorder, CircleShape)
        )

        Row(modifier = Modifier.fillMaxSize()) {
            labels.forEachIndexed { idx, label ->
                val selected = idx == selectedIndex
                val textColor by animateColorAsState(
                    targetValue = if (selected) {
                        MaterialTheme.colorScheme.primary
                    } else {
                        MaterialTheme.colorScheme.onSurfaceVariant
                    },
                    animationSpec = tween(160),
                    label = "segmented_text_color"
                )
                Box(
                    modifier = Modifier
                        .weight(1f)
                        .fillMaxHeight()
                        .clip(CircleShape)
                        .clickable(
                            interactionSource = remember { MutableInteractionSource() },
                            indication = null,
                            role = Role.Tab,
                            onClick = {
                                if (!selected) {
                                    LiuxiaHaptics.tabTick(view, hapticsEnabled)
                                    onSelect(idx)
                                }
                            }
                        ),
                    contentAlignment = Alignment.Center
                ) {
                    Text(
                        text = label,
                        color = textColor,
                        fontSize = 13.5.sp,
                        fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                }
            }
        }
    }
}

/**
 * Crisp selectable pill chip with vibrant azure active tint and TG bounce.
 */
@Composable
fun LiuxiaChoicePill(
    label: String,
    selected: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    val view = LocalView.current
    val hapticsEnabled = LocalLiuxiaHapticsEnabled.current
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val scale by animateFloatAsState(
        targetValue = if (pressed) 0.93f else 1f,
        animationSpec = spring(dampingRatio = 0.56f, stiffness = 560f),
        label = "choice_pill_scale"
    )
    val bg by animateColorAsState(
        targetValue = if (selected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.surfaceVariant,
        animationSpec = tween(160),
        label = "choice_pill_bg"
    )
    val fg by animateColorAsState(
        targetValue = if (selected) MaterialTheme.colorScheme.onPrimary else MaterialTheme.colorScheme.onSurfaceVariant,
        animationSpec = tween(160),
        label = "choice_pill_fg"
    )
    Surface(
        modifier = modifier
            .graphicsLayer {
                scaleX = scale
                scaleY = scale
            }
            .clip(CircleShape)
            .clickable(interactionSource = interaction, indication = null, role = Role.Tab) {
                if (!selected) LiuxiaHaptics.tabTick(view, hapticsEnabled)
                onClick()
            },
        shape = CircleShape,
        color = bg
    ) {
        Text(
            text = label,
            color = fg,
            fontSize = 13.sp,
            fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium,
            maxLines = 1,
            modifier = Modifier.padding(horizontal = 15.dp, vertical = 8.dp)
        )
    }
}

/**
 * Compact TG-style action tile with colorful squircle badge.
 */
@Composable
fun LiuxiaActionTile(
    title: String,
    subtitle: String,
    icon: ImageVector,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    iconTint: Color = LiuxiaColors.Azure
) {
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val scale by animateFloatAsState(
        targetValue = if (pressed) 0.96f else 1f,
        animationSpec = spring(dampingRatio = 0.62f, stiffness = 540f),
        label = "action_tile_scale"
    )
    Surface(
        modifier = modifier
            .graphicsLayer {
                scaleX = scale
                scaleY = scale
            }
            .clip(LiuxiaCardDefaults.InnerTileShape)
            .clickable(interactionSource = interaction, indication = null, onClick = onClick),
        shape = LiuxiaCardDefaults.InnerTileShape,
        color = MaterialTheme.colorScheme.surfaceContainer,
        border = BorderStroke(0.75.dp, MaterialTheme.colorScheme.outline)
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 13.dp, vertical = 12.dp),
            horizontalArrangement = Arrangement.spacedBy(11.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            LiuxiaIconBadge(icon = icon, tint = iconTint, sizeDp = 34)
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(title, style = MaterialTheme.typography.titleMedium, fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text(subtitle, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
    }
}

@Composable
fun LiuxiaStatusPill(
    text: String,
    containerColor: Color = MaterialTheme.colorScheme.surfaceVariant,
    contentColor: Color = MaterialTheme.colorScheme.onSurfaceVariant,
    showDot: Boolean = false,
    modifier: Modifier = Modifier
) {
    Surface(
        modifier = modifier,
        shape = CircleShape,
        color = containerColor
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 11.dp, vertical = 5.dp),
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            if (showDot) {
                Box(
                    modifier = Modifier
                        .size(6.dp)
                        .clip(CircleShape)
                        .background(contentColor)
                )
            }
            Text(
                text = text,
                color = contentColor,
                fontSize = 12.sp,
                fontWeight = FontWeight.SemiBold,
                maxLines = 1
            )
        }
    }
}

/**
 * Clean switch row with subtle native toggle haptic feedback and optional squircle icon.
 */
@Composable
fun LiuxiaSwitchRow(
    title: String,
    subtitle: String,
    checked: Boolean,
    onCheckedChange: (Boolean) -> Unit,
    modifier: Modifier = Modifier,
    leadingIcon: ImageVector? = null,
    iconTint: Color = LiuxiaColors.Azure
) {
    val view = LocalView.current
    val hapticsEnabled = LocalLiuxiaHapticsEnabled.current
    Surface(
        modifier = modifier.fillMaxWidth(),
        shape = LiuxiaCardDefaults.InnerTileShape,
        color = MaterialTheme.colorScheme.surfaceContainer
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 13.dp, vertical = 11.dp),
            horizontalArrangement = Arrangement.spacedBy(12.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            if (leadingIcon != null) {
                LiuxiaIconBadge(icon = leadingIcon, tint = iconTint, sizeDp = 32)
            }
            Column(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(2.dp)
            ) {
                Text(title, style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Medium)
                Text(subtitle, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            Switch(
                checked = checked,
                onCheckedChange = { next ->
                    LiuxiaHaptics.toggle(view, next, hapticsEnabled)
                    onCheckedChange(next)
                },
                colors = SwitchDefaults.colors(
                    checkedThumbColor = MaterialTheme.colorScheme.onPrimary,
                    checkedTrackColor = MaterialTheme.colorScheme.primary,
                    uncheckedThumbColor = Color.White,
                    uncheckedTrackColor = MaterialTheme.colorScheme.outlineVariant,
                    uncheckedBorderColor = Color.Transparent
                )
            )
        }
    }
}

/**
 * Crisp text field supporting both light/dark cards and luminous gradient hero cards.
 */
@Composable
fun LiuxiaTextField(
    value: String,
    onValueChange: (String) -> Unit,
    placeholder: String = "",
    modifier: Modifier = Modifier,
    label: String? = null,
    singleLine: Boolean = true,
    minLines: Int = 1,
    onDarkSurface: Boolean = false,
    visualTransformation: VisualTransformation = VisualTransformation.None,
    keyboardOptions: KeyboardOptions = KeyboardOptions.Default,
    keyboardActions: KeyboardActions = KeyboardActions.Default,
    leadingIcon: (@Composable () -> Unit)? = null,
    trailingIcon: (@Composable () -> Unit)? = null
) {
    val colors = if (onDarkSurface) {
        OutlinedTextFieldDefaults.colors(
            focusedTextColor = Color.White,
            unfocusedTextColor = Color.White,
            focusedBorderColor = Color.White.copy(alpha = 0.72f),
            unfocusedBorderColor = Color.White.copy(alpha = 0.28f),
            focusedContainerColor = Color.White.copy(alpha = 0.16f),
            unfocusedContainerColor = Color.White.copy(alpha = 0.10f),
            cursorColor = Color.White
        )
    } else {
        OutlinedTextFieldDefaults.colors(
            focusedBorderColor = MaterialTheme.colorScheme.primary,
            unfocusedBorderColor = MaterialTheme.colorScheme.outline,
            focusedContainerColor = MaterialTheme.colorScheme.surface,
            unfocusedContainerColor = MaterialTheme.colorScheme.surfaceContainer,
            cursorColor = MaterialTheme.colorScheme.primary
        )
    }
    OutlinedTextField(
        value = value,
        onValueChange = onValueChange,
        label = label?.let { text ->
            {
                Text(
                    text = text,
                    style = MaterialTheme.typography.labelMedium,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
            }
        },
        placeholder = if (placeholder.isNotEmpty()) {
            {
                Text(
                    text = placeholder,
                    style = MaterialTheme.typography.bodyMedium,
                    color = if (onDarkSurface) Color.White.copy(alpha = 0.68f) else MaterialTheme.colorScheme.onSurfaceVariant
                )
            }
        } else {
            null
        },
        singleLine = singleLine,
        minLines = if (singleLine) 1 else minLines,
        visualTransformation = visualTransformation,
        keyboardOptions = keyboardOptions,
        keyboardActions = keyboardActions,
        leadingIcon = leadingIcon,
        trailingIcon = trailingIcon,
        shape = LiuxiaCardDefaults.InputShape,
        colors = colors,
        modifier = modifier.fillMaxWidth()
    )
}

/**
 * Gentle top status-bar protection gradient per edge-to-edge guidelines.
 */
@Composable
fun LiuxiaStatusBarProtection(modifier: Modifier = Modifier) {
    val bg = MaterialTheme.colorScheme.background
    val topHeight = with(LocalDensity.current) {
        (WindowInsets.statusBars.getTop(this) * 1.15f).toDp()
    }
    if (topHeight > 0.dp) {
        Spacer(
            modifier = modifier
                .fillMaxWidth()
                .height(topHeight)
                .background(
                    Brush.verticalGradient(
                        listOf(bg, bg.copy(alpha = 0.85f), Color.Transparent)
                    )
                )
        )
    }
}

@Composable
fun LiuxiaKeyValueRow(
    label: String,
    value: String,
    modifier: Modifier = Modifier,
    valueColor: Color = MaterialTheme.colorScheme.onSurface,
    trailing: (@Composable RowScope.() -> Unit)? = null
) {
    Surface(
        modifier = modifier.fillMaxWidth(),
        shape = RoundedCornerShape(13.dp),
        color = MaterialTheme.colorScheme.surfaceContainer
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 13.dp, vertical = 10.dp),
            horizontalArrangement = Arrangement.spacedBy(12.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(
                text = label,
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1
            )
            Row(
                modifier = Modifier.weight(1f),
                horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    text = value,
                    style = MaterialTheme.typography.bodyMedium,
                    fontWeight = FontWeight.SemiBold,
                    color = valueColor,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f, fill = false)
                )
                trailing?.invoke(this)
            }
        }
    }
}
