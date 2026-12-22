package expo.modules.deepworkcall

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.SystemClock
import android.util.Log

/** Sets the plan with Android's alarm clock and carries each alarm out when it is due. */
internal object Alarms {
  /** Android allows 500 for an app; the rest follow as these go off. */
  private const val MAX_ARMED = 250

  /** An alarm this late has been held back or lost (an exact one arrives within seconds). */
  private const val GRACE = 90_000L

  // Android forgets every alarm when it stops an app by force, without telling it. So the
  // first pass after the app starts sets them all again.
  private var allSet = false

  @Synchronized
  fun arm(context: Context) {
    val manager = context.getSystemService(AlarmManager::class.java) ?: return
    val now = Clock.now()
    val fired = Store.fired(context)
    val waiting = Store.plan(context).filter { it.id !in fired }
    // one that is due this very moment may still be on its way
    val next = waiting.filter { it.at > now - GRACE }.take(MAX_ARMED)
    val before = Store.armed(context)
    val wanted = next.map { it.id }.toSet()
    val known = waiting.map { it.id }.toSet()
    before.filter { (id, at) -> id !in wanted && (at > now || id !in known) }.keys.forEach { manager.cancel(due(context, it)) }
    val armed = mutableMapOf<String, Long>()
    for (alarm in next) {
      if (!(allSet && before[alarm.id] == alarm.at) && !set(context, manager, alarm)) break
      armed[alarm.id] = alarm.at
    }
    Store.setArmed(context, armed)
    allSet = true
    Log.i(TAG, "armed ${armed.size}, next ${next.firstOrNull()?.id}")
  }

  /** Android has dropped the alarms (restart, app update, clock change): set them all again. */
  fun armAgain(context: Context) {
    synchronized(this) { allSet = false }
    arm(context)
  }

  /** Nothing is waiting any more. */
  @Synchronized
  fun clear(context: Context) {
    val manager = context.getSystemService(AlarmManager::class.java) ?: return
    Store.armed(context).keys.forEach { manager.cancel(due(context, it)) }
    Store.setArmed(context, emptyMap())
  }

  fun exactAllowed(context: Context): Boolean =
    Build.VERSION.SDK_INT < Build.VERSION_CODES.S ||
      context.getSystemService(AlarmManager::class.java)?.canScheduleExactAlarms() == true

  private fun set(context: Context, manager: AlarmManager, alarm: Alarm): Boolean {
    val due = due(context, alarm.id)
    try {
      when {
        !exactAllowed(context) -> manager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, alarm.at, due)
        alarm.strong -> manager.setAlarmClock(AlarmManager.AlarmClockInfo(alarm.at, openApp(context)), due)
        else -> manager.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, alarm.at, due)
      }
    } catch (e: SecurityException) {
      Log.w(TAG, "exact alarms are off", e)
      manager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, alarm.at, due)
    } catch (e: IllegalStateException) {
      Log.w(TAG, "no room for more alarms", e)
      return false
    }
    return true
  }

  private fun due(context: Context, id: String): PendingIntent = PendingIntent.getBroadcast(
    context,
    0,
    Intent(context, AlarmReceiver::class.java).setAction(AlarmReceiver.DUE).setData(Uri.fromParts("deepwork-alarm", id, null)),
    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
  )

  private fun openApp(context: Context): PendingIntent = PendingIntent.getActivity(
    context,
    1,
    Intent(Intent.ACTION_VIEW, Uri.parse("deepwork://today")).setPackage(context.packageName).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
  )

  /** Something is due: `source` is its alarm, the server's push, or a late find. Each goes off once. */
  fun goOff(context: Context, alarm: Alarm, source: String) {
    val now = Clock.now()
    if (!Store.claim(context, alarm.id)) return
    val late = if (now - alarm.at > MINUTE) "$source, ${(now - alarm.at) / MINUTE} min late" else source
    when {
      now > alarm.until -> Store.log(context, alarm, "late", late)
      alarm.unlessAnswered && Store.answered(context, alarm.group) -> Store.log(context, alarm, "not_needed", late)
      alarm.mode == Alarm.CALL -> RingService.ring(context, alarm, late)
      alarm.mode == Alarm.SILENT -> {
        Store.log(context, alarm, "synced", late)
        SyncService.start(context, "timer")
      }
      Notes.show(context, alarm) -> Store.log(context, alarm, "shown", late)
      else -> Store.log(context, alarm, "hidden", "notifications are off")
    }
  }

  /**
   * Alarms whose time passed without a sound, because the phone was off or had stopped the app.
   * What still helps goes off now; the rest is written down with the reason, so the app can say
   * what is wrong with this phone's settings. With the app open (`ring` false) no call rings.
   */
  fun catchUp(context: Context, ring: Boolean = true) {
    val now = Clock.now()
    val past = Store.plan(context).filter { it.at < now - GRACE }
    val fired = Store.fired(context)
    val silent = past.filter { it.id !in fired }
    if (silent.isEmpty()) return
    val started = now - SystemClock.elapsedRealtime()
    // the newest of each session, unless something newer about it was already shown
    val useful = past.groupBy { it.group.ifEmpty { it.id } }
      .values.map { about -> about.maxBy { it.at } }
      .filter { now <= it.until && (ring || it.mode != Alarm.CALL) }
      .map { it.id }
      .toSet()
    for (alarm in silent) {
      val why = if (alarm.at < started) "phone_off" else "blocked"
      if (alarm.id in useful) {
        Store.log(context, alarm, why)
        goOff(context, alarm, "found late")
      } else if (Store.claim(context, alarm.id)) {
        Store.log(context, alarm, why)
      }
    }
  }
}
