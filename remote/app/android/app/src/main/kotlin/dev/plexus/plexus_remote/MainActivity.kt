package dev.plexus.plexus_remote

import android.content.Intent
import android.os.Bundle
import io.flutter.embedding.android.FlutterFragmentActivity

// A FragmentActivity, because the system's unlock dialog needs one.
class MainActivity : FlutterFragmentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        PlexusEngine.get(this)
        PhoneBridge.activity = this
        Notices.prepare(this)
        if (savedInstanceState == null) PhoneBridge.opened = intent.getStringExtra("session")
        super.onCreate(savedInstanceState)
    }

    override fun getCachedEngineId() = PlexusEngine.ID
    override fun shouldDestroyEngineWithHost() = false

    override fun onStart() {
        super.onStart()
        Notices.appOpened(this)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        PhoneBridge.opened = intent.getStringExtra("session") ?: return
        PhoneBridge.tell("open")
    }

    @Suppress("OVERRIDE_DEPRECATION")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == FileBridge.PICK) FileBridge.picked(this, resultCode, data)
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == PhoneBridge.ASK_NOTIFICATIONS) PhoneBridge.answered(this)
    }

    override fun onDestroy() {
        super.onDestroy()
        if (PhoneBridge.activity === this) PhoneBridge.activity = null
        if (isFinishing && !LinkService.running) PlexusEngine.release()
    }
}
