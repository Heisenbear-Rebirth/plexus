import java.util.Properties

plugins {
    id("com.android.application")
    id("kotlin-android")
    // The Flutter Gradle Plugin must be applied after the Android and Kotlin Gradle plugins.
    id("dev.flutter.flutter-gradle-plugin")
}

android {
    namespace = "dev.plexus.plexus_remote"
    compileSdk = flutter.compileSdkVersion
    ndkVersion = flutter.ndkVersion

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = JavaVersion.VERSION_17.toString()
    }

    defaultConfig {
        applicationId = "dev.plexus.plexus_remote"
        // Android 9: no cleartext traffic by default, and the system's own unlock dialog.
        minSdk = 28
        targetSdk = flutter.targetSdkVersion
        versionCode = flutter.versionCode
        versionName = flutter.versionName
    }

    // The signing key stays outside the repository. Without it, a debug key is used.
    val keyFile = rootProject.file("key.properties")
    if (keyFile.exists()) {
        val key = Properties().apply { keyFile.inputStream().use { stream -> load(stream) } }
        signingConfigs {
            create("release") {
                storeFile = file(key.getProperty("storeFile"))
                storePassword = key.getProperty("storePassword")
                keyAlias = key.getProperty("keyAlias")
                keyPassword = key.getProperty("keyPassword")
            }
        }
    }

    buildTypes {
        release {
            signingConfig = signingConfigs.findByName("release") ?: signingConfigs.getByName("debug")
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
        }
    }
}

flutter {
    source = "../.."
}

/** Draws the status icons that RingIcons.kt picks from. */
abstract class DrawRings : DefaultTask() {
    @get:OutputDirectory
    abstract val out: DirectoryProperty

    // The colours of the island (public/island.css): the dots by state, the arcs by level.
    private val dots = mapOf("r" to "#FF0A84FF", "a" to "#FFFF9F0A", "m" to "#FFBF5AF2", "i" to "#FF30D158")
    private val arcs = mapOf("n" to "#FFFFFFFF", "w" to "#FFFFD60A", "h" to "#FFFF453A")

    // For one, two and three rings: which fillings there are of each level. The same as in RingIcons.kt.
    private val looks = listOf(
        mapOf("n" to (0..100 step 5).toList(), "w" to (30..100 step 5).toList(), "h" to (50..100 step 5).toList()),
        mapOf("n" to listOf(0, 25, 50, 75), "w" to listOf(40, 65, 90), "h" to listOf(70, 95)),
        mapOf("n" to listOf(30), "w" to listOf(60), "h" to listOf(90)),
    )

    private fun circle(x: Double, radius: Double) = "M$x,${12 - radius} a$radius,$radius 0 1,1 -0.01,0 z" // Clockwise from the top.

    private fun ring(x: Double, radius: Double, look: Triple<String, String, Int>): String {
        val (state, level, percent) = look
        val line = """android:pathData="${circle(x, radius)}" android:strokeWidth="${radius * if (radius > 8) .33 else .44}""""
        val arc = if (percent == 0) "" else """<path $line android:strokeColor="${arcs[level]}" android:strokeLineCap="round" android:trimPathEnd="${percent / 100.0}"/>"""
        return """<path $line android:strokeColor="#FFFFFFFF" android:strokeAlpha="0.3"/>$arc<path android:pathData="${circle(x, radius * .37)}" android:fillColor="${dots[state]}"/>"""
    }

    @TaskAction
    fun draw() {
        val folder = out.get().dir("drawable").asFile.apply { deleteRecursively(); mkdirs() }
        looks.forEachIndexed { index, fillings ->
            val count = index + 1
            val states = if (count == 1) dots.keys else dots.keys - "i"
            val all = states.flatMap { state -> fillings.flatMap { (level, steps) -> steps.map { Triple(state, level, it) } } }
            val places = when (count) { 1 -> listOf(12.0); 2 -> listOf(5.75, 18.25); else -> listOf(4.0, 12.0, 20.0) }
            val radius = when (count) { 1 -> 9.0; 2 -> 4.6; else -> 3.05 }
            var rows = listOf(emptyList<Triple<String, String, Int>>())
            repeat(count) { rows = rows.flatMap { row -> all.map { row + it } } }
            for (row in rows) {
                val name = "ic_rings" + row.joinToString("") { (state, level, percent) -> "_$state$level$percent" }
                File(folder, "$name.xml").writeText(
                    """<vector xmlns:android="http://schemas.android.com/apk/res/android" android:width="24dp" android:height="24dp" android:viewportWidth="24" android:viewportHeight="24">""" +
                        row.mapIndexed { place, look -> ring(places[place], radius, look) }.joinToString("") + "</vector>",
                )
            }
        }
    }
}

val drawRings = tasks.register<DrawRings>("drawRings")
androidComponents {
    onVariants { variant -> variant.sources.res?.addGeneratedSourceDirectory(drawRings, DrawRings::out) }
}
