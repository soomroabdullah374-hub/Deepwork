package expo.modules.deepworkcall

import android.Manifest
import android.content.Context
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Log
import com.google.firebase.messaging.FirebaseMessaging
import expo.modules.interfaces.permissions.Permissions
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import org.json.JSONObject
import kotlin.concurrent.thread

/**
 * The app's hands on this phone: it hands over its plan as JSON, and this side rings, shows and
 * remembers. See index.ts for what each function takes and gives.
 */
class DeepworkCallModule : Module() {
  private val context: Context
    get() = appContext.reactContext?.applicationContext ?: throw IllegalStateException("The app is not ready")

  override fun definition() = ModuleDefinition {
    Name("DeepworkCall")
    Events("onChange")

    OnCreate {
      Bridge.listener = { sendEvent("onChange", mapOf("what" to it)) }
      Notes.channels(context)
    }

    OnDestroy {
      Bridge.listener = null
    }

    // Not on the app's own thread: a phone can take a moment to set 200 alarms.
    AsyncFunction("setPlan") { json: String ->
      val plan = JSONObject(json)
      val groups = plan.optJSONArray("groups")?.let { list -> (0 until list.length()).map { list.getString(it) }.toSet() } ?: emptySet()
      Alarms.catchUp(context, ring = false)
      Store.setPlan(context, plan.getJSONArray("alarms"), plan.getJSONObject("settings"), groups)
      Alarms.arm(context)
      Notes.hideOthers(context, groups)
      Store.armed(context).size
    }

    // The same as anything in the plan, some seconds from now (the tests in Settings).
    Function("goOffIn") { seconds: Double, json: String ->
      val alarm = Alarm.parse(json).again(Clock.now() + (seconds * 1000).toLong(), "t")
      Store.add(context, alarm)
      Alarms.arm(context)
    }

    Function("callNow") { json: String ->
      val alarm = Alarm.parse(json)
      Handler(Looper.getMainLooper()).post { safely("the call you asked for") { RingService.askedFor(context, alarm) } }
    }

    // Answers once the app's window is in front.
    AsyncFunction("openedAt") { promise: Promise -> Opening.whenKnown { promise.resolve(it) } }

    Function("currentCall") { CallActivity.state() }
    Function("callReady") { CallActivity.ready() }
    Function("endCall") { url: String? -> CallActivity.end(url) }

    // "Done" on a call about a reminder of your own: nothing more comes about it.
    Function("finish") { json: String -> Buttons.finish(context, Alarm.parse(json)) }

    Function("history") { Store.history(context) }
    Function("queue") { Store.queue(context) }
    Function("dequeue") { ids: List<String> -> Store.dequeue(context, ids.toSet()) }

    Function("checks") { Checks.read(context).toString() }
    Function("openSetting") { name: String -> Checks.open(context, name) }

    Function("showFocus") { json: String -> Notes.focus(context, JSONObject(json)) }
    Function("hideFocus") { Notes.hideFocus(context) }

    Function("installed") { Updates.installed(context).toString() }

    // Takes its time, so it gets a thread of its own; "update" events say when more of it is there.
    AsyncFunction("fetchUpdate") { json: String, promise: Promise ->
      val context = context
      thread(name = "deepwork-update") {
        promise.resolve(
          try {
            Updates.fetch(context, NewVersion.parse(json))
          } catch (e: Exception) {
            Log.w(TAG, "the new version could not be fetched", e)
            "offline"
          },
        )
      }
    }
    Function("updateFetched") { Updates.fetched.toDouble() }
    Function("askUpdate") { json: String -> Updates.ask(context, NewVersion.parse(json)) }
    Function("updateWhenIdle") { json: String -> Updates.whenIdle(context, NewVersion.parse(json)) }

    // The account was deleted: nothing may ring or show any more.
    Function("clear") {
      Alarms.clear(context)
      Store.clear(context)
      Notes.hideAll(context)
    }

    AsyncFunction("askNotifications") { promise: Promise ->
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        Permissions.askForPermissionsWithPermissionsManager(appContext.permissions, promise, Manifest.permission.POST_NOTIFICATIONS)
      } else {
        val on = Notes.allowed(context)
        promise.resolve(mapOf("granted" to on, "canAskAgain" to false, "status" to if (on) "granted" else "denied", "expires" to "never"))
      }
    }

    // This phone's address for the server's backup reminders.
    AsyncFunction("pushToken") { promise: Promise ->
      FirebaseMessaging.getInstance().token
        .addOnSuccessListener { promise.resolve(it) }
        .addOnFailureListener { promise.reject("ERR_PUSH_TOKEN", it.message, it) }
    }
  }
}
