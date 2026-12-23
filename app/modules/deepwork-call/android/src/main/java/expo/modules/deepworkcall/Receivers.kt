package expo.modules.deepworkcall

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.util.Log
import org.json.JSONObject
import kotlin.math.max

/** An alarm's time has come. */
class AlarmReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val alarm = intent.data?.schemeSpecificPart?.let { Store.find(context, it) }
    if (alarm == null) {
      Log.i(TAG, "alarm without a plan: ${intent.data}")
      return
    }
    safely("the alarm ${alarm.id}") { Alarms.goOff(context, alarm, "alarm") }
    safely("catching up") { Alarms.catchUp(context) }
    safely("setting the alarms") { Alarms.arm(context) }
  }

  internal companion object {
    const val DUE = "expo.modules.deepworkcall.DUE"
  }
}

/** The phone started, the app was updated, or the clock changed: Android has dropped the alarms. */
class SystemReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    Log.i(TAG, "system: ${intent.action}")
    safely("making the channels") { Notes.channels(context) }
    safely("catching up") { Alarms.catchUp(context) }
    safely("setting the alarms") { Alarms.armAgain(context) }
    if (intent.action == Intent.ACTION_MY_PACKAGE_REPLACED) safely("cleaning up after the update") { Updates.clean(context) }
    // the daily ones depend on the clock and the time zone
    SyncService.start(context, "system")
  }
}

/** A button on a reminder that does not need the app on screen. */
class ButtonReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val alarm = intent.getStringExtra(ALARM)?.let { Alarm.parse(it) } ?: return
    val button = intent.getStringExtra(BUTTON) ?: return
    safely("the button $button") { Buttons.press(context, alarm, button) }
  }

  internal companion object {
    private const val ALARM = "alarm"
    private const val BUTTON = "button"

    fun intent(context: Context, alarm: Alarm, button: String): Intent = Intent(context, ButtonReceiver::class.java)
      .setAction("expo.modules.deepworkcall.BUTTON")
      .setData(Uri.fromParts("deepwork-button", "$button ${alarm.id}", null))
      .putExtra(ALARM, alarm.json.toString())
      .putExtra(BUTTON, button)
  }
}

/**
 * What the buttons do. The change is made on the phone at once and queued for the server;
 * the app's sync sends it now if there is internet, and otherwise as soon as there is.
 */
internal object Buttons {
  private const val REPEAT = 10

  fun press(context: Context, alarm: Alarm, button: String) {
    val now = Clock.now()
    val words = Store.words(context)
    val later = now + REPEAT * MINUTE
    Store.log(context, alarm, "pressed", button)
    var changed = false
    when (button) {
      "decline" -> RingService.decline(context, alarm)
      // seen: no call for this one
      "ok" -> Store.answer(context, alarm.group)
      // the same reminder again; its call still comes if that one is missed too
      "again" -> {
        Store.add(context, alarm.again(later, "r"))
        Notes.confirm(context, words["reminding"].replace("{time}", Notes.clock(context, later)))
      }
      // the session itself moves
      "snooze" -> {
        val start = max(now, alarm.startsAt) + REPEAT * MINUTE
        Store.answer(context, alarm.group)
        Store.enqueue(context, "snooze", alarm.blockId, REPEAT)
        Store.dropGroup(context, alarm.group)
        // until the app has worked out the new times
        Store.add(
          context,
          alarm.again(start, "s") {
            put("starts_at", start)
            put("group", "moved:${alarm.blockId}")
            // the text still names the old time
            put("body", Notes.clock(context, start))
            remove("body_now")
          },
        )
        Notes.confirm(context, words["snoozed"].replace("{time}", Notes.clock(context, start)))
        changed = true
      }
      "skip", "done" -> {
        Store.answer(context, alarm.group)
        if (alarm.blockId.isEmpty()) {
          // a reminder of your own: only this phone knows that it is done
          Store.finish(context, alarm.group)
        } else {
          Store.enqueue(context, if (button == "skip") "skip" else "finish", alarm.blockId)
          Store.dropGroup(context, alarm.group)
          changed = true
        }
        Notes.confirm(context, words[if (button == "skip") "skipped" else "done"])
      }
      "extend" -> {
        Store.enqueue(context, "extend", alarm.blockId, REPEAT)
        Notes.confirm(context, words["extended"].replace("{time}", Notes.clock(context, max(now, alarm.startsAt) + REPEAT * MINUTE)))
        changed = true
      }
    }
    // a declined call leaves "It's time" where it is, to start from there
    if (button != "decline") Notes.hide(context, alarm)
    Alarms.arm(context)
    if (changed) SyncService.start(context, "button")
  }

  /** "Done" on a call about a reminder of your own. */
  fun finish(context: Context, alarm: Alarm) {
    Store.log(context, alarm, "pressed", "done")
    Store.finish(context, alarm.group)
    Notes.hide(context, alarm)
    Alarms.arm(context)
  }

  /** The app was opened from a reminder: that counts as seeing it. */
  fun opened(context: Context, id: String, group: String, button: String) {
    val alarm = Store.find(context, id) ?: Alarm(JSONObject().put("id", id).put("group", group))
    Store.answer(context, group)
    Store.log(context, alarm, "opened", button)
    Notes.hide(context, alarm)
  }
}
