package dev.plexus.plexus_remote

import android.os.Build
import android.provider.Settings
import io.flutter.embedding.android.FlutterFragmentActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel

// A FragmentActivity, because the system's unlock dialog needs one.
class MainActivity : FlutterFragmentActivity() {
    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        // The name shown in the computer's list of phones.
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "dev.plexus/phone").setMethodCallHandler { call, result ->
            if (call.method == "name") {
                result.success(Settings.Global.getString(contentResolver, Settings.Global.DEVICE_NAME) ?: Build.MODEL)
            } else {
                result.notImplemented()
            }
        }
    }
}
