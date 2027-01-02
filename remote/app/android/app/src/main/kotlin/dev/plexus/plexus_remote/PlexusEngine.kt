package dev.plexus.plexus_remote

import android.content.Context
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.embedding.engine.FlutterEngineCache
import io.flutter.embedding.engine.dart.DartExecutor

/**
 * The app's one Flutter engine. The screen and the background service share it,
 * so there is a single connection to the computer and nothing runs twice.
 */
object PlexusEngine {
    const val ID = "plexus"

    fun get(context: Context): FlutterEngine = FlutterEngineCache.getInstance().get(ID) ?: FlutterEngine(context.applicationContext).also { engine ->
        FlutterEngineCache.getInstance().put(ID, engine)
        PhoneBridge.attach(context.applicationContext, engine)
        FileBridge.attach(context.applicationContext, engine)
        engine.dartExecutor.executeDartEntrypoint(DartExecutor.DartEntrypoint.createDefault())
    }

    /** Without the service, nothing is left to do once the screen is gone. */
    fun release() {
        val engine = FlutterEngineCache.getInstance().get(ID) ?: return
        FlutterEngineCache.getInstance().remove(ID)
        PhoneBridge.detach()
        FileBridge.detach()
        engine.destroy()
    }
}
