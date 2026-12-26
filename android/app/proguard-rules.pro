# WebRTC native JNI & signaling bindings
-keep class org.webrtc.** { *; }
-dontwarn org.webrtc.**

# Kyant0 AndroidLiquidGlass (AGSL RuntimeShader, ModifierNode, Backdrop effects & shapes)
-keep class com.kyant.backdrop.** { *; }
-keep class com.kyant.shapes.** { *; }
-dontwarn com.kyant.backdrop.**
-dontwarn com.kyant.shapes.**

# CameraX & Media3 Transformer hardware pipelines
-keep class androidx.camera.** { *; }
-keep class androidx.media3.** { *; }
-dontwarn androidx.camera.**
-dontwarn androidx.media3.**

# Offline OCR (Tesseract / Leptonica JNI) & PDFBox-Android (plus reflection-loaded FontBox / Harmony / BouncyCastle)
-keep class com.googlecode.tesseract.** { *; }
-keep class com.googlecode.leptonica.** { *; }
-keep class com.tom_roush.pdfbox.** { *; }
-keep class com.tom_roush.fontbox.** { *; }
-keep class com.tom_roush.harmony.** { *; }
-keep class org.bouncycastle.** { *; }
-dontwarn com.gemalto.jp2.**
-dontwarn org.bouncycastle.**
-dontwarn org.apache.commons.**
-dontwarn java.awt.**
-dontwarn javax.imageio.**

# OkHttp / Okio & Kotlin reflection safety
-dontwarn okhttp3.**
-dontwarn okio.**
-dontwarn javax.annotation.**
-dontwarn org.conscrypt.**
-dontwarn org.openjsse.**
-keepattributes Signature,InnerClasses,EnclosingMethod,*Annotation*
