plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.compose)
}

android {
    namespace = "com.liuxia.app"
    compileSdk = 37

    defaultConfig {
        applicationId = "com.liuxia.app"
        minSdk = 26
        targetSdk = 36
        versionCode = 114
        versionName = "1.3.6"

        val defaultOrigin = (project.findProperty("liuxia.defaultServerOrigin") as String?)
            ?: "https://liuxia.example.com"
        buildConfigField("String", "DEFAULT_SERVER_ORIGIN", "\"$defaultOrigin\"")
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }

    splits {
        abi {
            isEnable = true
            reset()
            include("arm64-v8a", "armeabi-v7a")
            isUniversalApk = true
        }
    }

    signingConfigs {
        val ksPath = System.getenv("LIUXIA_KEYSTORE_PATH") ?: (project.findProperty("liuxia.keystorePath") as String?)
        if (!ksPath.isNullOrBlank() && file(ksPath).exists()) {
            create("release") {
                storeFile = file(ksPath)
                storePassword = System.getenv("LIUXIA_KEYSTORE_PASSWORD")
                    ?: (project.findProperty("liuxia.keystorePassword") as String?) ?: ""
                keyAlias = System.getenv("LIUXIA_KEY_ALIAS")
                    ?: (project.findProperty("liuxia.keyAlias") as String?) ?: "liuxia"
                keyPassword = System.getenv("LIUXIA_KEY_PASSWORD")
                    ?: (project.findProperty("liuxia.keyPassword") as String?) ?: ""
            }
        }
    }

    buildTypes {
        debug {
            applicationIdSuffix = ".debug"
        }
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
            signingConfig = signingConfigs.findByName("release") ?: signingConfigs.getByName("debug")
        }
    }

    packaging {
        resources {
            excludes += setOf(
                "META-INF/DEPENDENCIES",
                "META-INF/LICENSE*",
                "META-INF/NOTICE*",
                "META-INF/*.kotlin_module"
            )
        }
    }

    testOptions {
        unitTests.isReturnDefaultValues = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

dependencies {
    implementation(project(":core:common"))
    implementation(project(":core:network"))
    implementation(project(":core:ui"))
    implementation(project(":feature:transfer"))
    implementation(project(":feature:docscan"))
    implementation(project(":feature:media"))
    implementation(project(":feature:vault"))

    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.lifecycle.runtime.ktx)
    implementation(libs.androidx.lifecycle.runtime.compose)
    implementation(libs.androidx.activity.compose)
    implementation(libs.pdfbox.android)

    implementation(platform(libs.androidx.compose.bom))
    implementation(libs.androidx.compose.ui)
    implementation(libs.androidx.compose.foundation)
    implementation(libs.androidx.compose.material3)
    implementation(libs.androidx.compose.material.icons)

    testImplementation(libs.junit)
}
