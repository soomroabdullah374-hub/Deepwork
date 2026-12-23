package expo.modules.deepworkcall

import android.app.Activity
import android.app.Application
import android.content.Context
import android.content.Intent
import android.os.Bundle
import expo.modules.core.interfaces.ApplicationLifecycleListener
import expo.modules.core.interfaces.Package
import expo.modules.core.interfaces.ReactActivityLifecycleListener
import kotlin.concurrent.thread

/** Expo finds this class by its name and calls it when the app's process starts. */
class DeepworkPackage : Package {
  override fun createApplicationLifecycleListeners(context: Context?): List<ApplicationLifecycleListener> =
    listOf(
      object : ApplicationLifecycleListener {
        override fun onCreate(application: Application) {
          application.registerActivityLifecycleCallbacks(App)
        }
      },
    )

  override fun createReactActivityLifecycleListeners(activityContext: Context?): List<ReactActivityLifecycleListener> =
    listOf(OpenedFromNote(activityContext))
}

/** Knows whether DeepWork is on screen, and puts the alarms right whenever it opens. */
internal object App : Application.ActivityLifecycleCallbacks {
  private var started = 0
  private var checked = false

  val inFront: Boolean
    get() = started > 0

  override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) {
    if (checked) return
    checked = true
    val context = activity.applicationContext
    // A phone that stopped the app by force has dropped its alarms: set them again now, even
    // before the app itself has loaded.
    thread(name = "deepwork-alarms") {
      safely("making the channels") { Notes.channels(context) }
      safely("catching up") { Alarms.catchUp(context, ring = false) }
      safely("setting the alarms") { Alarms.arm(context) }
    }
  }

  override fun onActivityStarted(activity: Activity) {
    started++
  }

  override fun onActivityStopped(activity: Activity) {
    started--
  }

  override fun onActivityResumed(activity: Activity) = Unit

  override fun onActivityPaused(activity: Activity) = Unit

  override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) = Unit

  override fun onActivityDestroyed(activity: Activity) = Unit
}

/** Notices when the app is opened from a reminder: that one has been seen. */
internal class OpenedFromNote(private val context: Context?) : ReactActivityLifecycleListener {
  override fun onCreate(activity: Activity?, savedInstanceState: Bundle?) {
    if (savedInstanceState == null) seen(activity?.intent)
  }

  override fun onNewIntent(intent: Intent?): Boolean {
    seen(intent)
    return false
  }

  private fun seen(intent: Intent?) {
    // opened again from the recent apps with the same intent
    if (intent == null || intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0) return
    val id = intent.getStringExtra(ALARM) ?: return
    Buttons.opened(context ?: return, id, intent.getStringExtra(GROUP) ?: "", intent.getStringExtra(BUTTON) ?: "open")
  }

  companion object {
    const val ALARM = "deepwork_alarm"
    const val GROUP = "deepwork_alarm_group"
    const val BUTTON = "deepwork_button"
  }
}
