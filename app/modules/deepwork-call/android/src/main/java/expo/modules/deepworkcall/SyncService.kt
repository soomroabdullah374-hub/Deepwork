package expo.modules.deepworkcall

import android.content.Context
import android.content.Intent
import android.util.Log
import com.facebook.react.HeadlessJsTaskService
import com.facebook.react.bridge.Arguments
import com.facebook.react.jstasks.HeadlessJsTaskConfig

/**
 * Runs the app's own sync (the "DeepworkSync" task in index.js) without opening the app: sends
 * what was pressed on a reminder, fetches the latest plan and sets the alarms for it.
 */
class SyncService : HeadlessJsTaskService() {
  override fun getTaskConfig(intent: Intent?): HeadlessJsTaskConfig = HeadlessJsTaskConfig(
    "DeepworkSync",
    Arguments.createMap().apply { putString("why", intent?.getStringExtra(WHY) ?: "") },
    60_000,
    true,
  )

  internal companion object {
    private const val WHY = "why"

    fun start(context: Context, why: String) {
      try {
        context.startService(Intent(context, SyncService::class.java).putExtra(WHY, why))
      } catch (e: Exception) {
        // Not allowed from the background just now: the app does it when it opens next.
        Log.i(TAG, "sync has to wait: ${e.message}")
      }
    }
  }
}
