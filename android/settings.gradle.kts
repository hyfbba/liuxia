pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}

dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
        maven { url = uri("https://jitpack.io") }
    }
}

rootProject.name = "LiuXia"
include(":app")
if (file("admin-app").isDirectory) {
    include(":admin-app")
}
include(":core:common")
include(":core:network")
include(":core:ui")
include(":feature:transfer")
include(":feature:docscan")
include(":feature:media")
include(":feature:vault")
