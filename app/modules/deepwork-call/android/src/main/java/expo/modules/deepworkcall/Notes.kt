package expo.modules.deepworkcall

import android.app.KeyguardManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Person
import android.content.Context
import android.content.Intent
import android.graphics.drawable.Icon
import android.media.AudioAttributes
import android.media.RingtoneManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.text.format.DateFormat
import android.util.Log
import android.widget.Toast
import org.json.JSONObject
import java.util.Date
import kotlin.math.max

/** Everything DeepWork puts in the notification shade. */
internal object Notes {
  const val REMINDERS = "reminders.2"

  /** Silent as a channel: RingService plays the ringtone, so it can go on until you answer. */
  const val CALLS = "calls.2"

  /** While the ringing screen is up: on any other channel a banner would lie over it. */
  const val CALLS_ON_SCREEN = "calls.screen.2"

  /** Only when the phone refuses to start RingService: this channel rings by itself. */
  const val CALLS_LOUD = "calls.loud.2"
  const val UPDATES = "updates.2"
  const val FOCUS = "focus.2"

  const val RING_ID = 7001
  private const val NOTE_ID = 7002
  private const val FOCUS_ID = 7003
  private const val CONFIRM_ID = 7004
  private const val BRAND = 0xFFB8532F.toInt()
  private const val GROUP = "deepwork_group"
  private const val NAME_LENGTH = 24
  val VIBRATION = longArrayOf(0, 350, 200, 350)

  fun manager(context: Context): NotificationManager? = context.getSystemService(NotificationManager::class.java)

  fun channels(context: Context) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val manager = manager(context) ?: return
    fun make(id: String, name: String, about: String, importance: Int, change: NotificationChannel.() -> Unit = {}) {
      manager.createNotificationChannel(
        NotificationChannel(id, name, importance).apply {
          description = about
          lockscreenVisibility = Notification.VISIBILITY_PUBLIC
          change()
        },
      )
    }
    make(REMINDERS, "Reminders", "Before a session or commitment, and when it starts", NotificationManager.IMPORTANCE_HIGH) {
      enableVibration(true)
      vibrationPattern = VIBRATION
    }
    make(CALLS, "Calls", "DeepWork calling you", NotificationManager.IMPORTANCE_HIGH) {
      setSound(null, null)
      enableVibration(false)
    }
    make(CALLS_ON_SCREEN, "Calls (on screen)", "While a call fills the screen", NotificationManager.IMPORTANCE_LOW)
    make(CALLS_LOUD, "Calls (backup)", "Rings when the phone holds back a normal call", NotificationManager.IMPORTANCE_HIGH) {
      setSound(
        RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE),
        AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE).build(),
      )
      enableVibration(true)
      vibrationPattern = RingService.VIBRATION
    }
    make(UPDATES, "Morning and evening notes", "Your day, your evening review and deadlines", NotificationManager.IMPORTANCE_DEFAULT)
    make(FOCUS, "Focus timer", "The session that is running now", NotificationManager.IMPORTANCE_LOW)
    // Left by versions before 2.0 and the libraries they used. Android's own default channel
    // ("miscellaneous") has to stay: asking to delete it stops the app.
    listOf("sessions", "deepwork-calls", "expo_notifications_fallback_notification_channel", "fcm_fallback_notification_channel")
      .forEach { old -> safely("deleting the channel $old") { manager.deleteNotificationChannel(old) } }
  }

  fun allowed(context: Context): Boolean = manager(context)?.areNotificationsEnabled() == true

  /** none, silent (no banner) or ok. */
  fun channelState(context: Context, id: String): String {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return "ok"
    val channel = manager(context)?.getNotificationChannel(id) ?: return "ok"
    return when {
      channel.importance == NotificationManager.IMPORTANCE_NONE -> "none"
      channel.importance < NotificationManager.IMPORTANCE_HIGH -> "silent"
      else -> "ok"
    }
  }

  fun builder(context: Context, channel: String): Notification.Builder {
    val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      Notification.Builder(context, channel)
    } else {
      @Suppress("DEPRECATION")
      Notification.Builder(context).apply {
        if (channel == FOCUS || channel == CALLS_ON_SCREEN) setPriority(Notification.PRIORITY_LOW)
        else if (channel != UPDATES) setPriority(Notification.PRIORITY_MAX)
        if (channel == REMINDERS) setDefaults(Notification.DEFAULT_ALL)
      }
    }
    return builder.setSmallIcon(R.drawable.deepwork_mark).setColor(BRAND)
  }

  private fun post(context: Context, tag: String?, id: Int, note: Notification): Boolean {
    if (!allowed(context)) return false
    return try {
      manager(context)?.notify(tag, id, note)
      true
    } catch (e: Exception) {
      Log.w(TAG, "notification refused", e)
      false
    }
  }

  // One note per session: "it's time" takes the place of "in 30 minutes". It is its group too:
  // Android bundles notes without one, and then their buttons are out of sight.
  private fun tag(alarm: Alarm) = alarm.group.ifEmpty { alarm.id }

  fun show(context: Context, alarm: Alarm): Boolean {
    if (alarm.kind == "end") hideFocus(context)
    val now = Clock.now()
    val words = Store.words(context)
    val body = alarm.body(now, words)
    // its own call rings or is being talked on: the note lies ready under it, without a sound
    val under = alarm.group.isNotEmpty() && (alarm.group == RingService.ringing?.group || alarm.group == CallActivity.group)
    val builder = if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
      builder(context, if (under) FOCUS else if (alarm.quiet) UPDATES else REMINDERS)
    } else {
      builder(context, if (alarm.quiet) UPDATES else REMINDERS)
        .apply { if (under) setGroupAlertBehavior(Notification.GROUP_ALERT_SUMMARY) }
    }
    builder
      .setGroup(tag(alarm))
      .setContentTitle(alarm.title(now, words))
      .setContentText(body)
      .setStyle(Notification.BigTextStyle().bigText(body))
      .setContentIntent(openApp(context, alarm, "open", alarm.url))
      .setAutoCancel(true)
      .setWhen(now)
      .setShowWhen(true)
      .setCategory(if (alarm.quiet) Notification.CATEGORY_STATUS else Notification.CATEGORY_REMINDER)
      .setVisibility(Notification.VISIBILITY_PUBLIC)
      .addExtras(Bundle().apply { putString(GROUP, alarm.group) })
    alarm.buttons.forEach { builder.addAction(action(context, alarm, it.id, it.label, it.url)) }
    return post(context, tag(alarm), NOTE_ID, builder.build())
  }

  fun hide(context: Context, alarm: Alarm) {
    manager(context)?.cancel(tag(alarm), NOTE_ID)
  }

  /** Takes away reminders about sessions that have moved, started or gone. */
  fun hideOthers(context: Context, groups: Set<String>) {
    val manager = manager(context) ?: return
    try {
      for (note in manager.activeNotifications) {
        val group = note.notification.extras?.getString(GROUP) ?: continue
        if (note.id == NOTE_ID && group.isNotEmpty() && group !in groups) manager.cancel(note.tag, note.id)
      }
    } catch (e: Exception) {
      Log.w(TAG, "could not read the shown notifications", e)
    }
  }

  /** A few seconds of "Moved to 8:10 PM" after a button: over the open app, or on the lock screen. */
  fun confirm(context: Context, text: String) {
    Log.i(TAG, "said: $text")
    if (context.getSystemService(KeyguardManager::class.java)?.isKeyguardLocked == false) {
      // a note without a sound would only be seen by pulling the shade down
      Handler(Looper.getMainLooper()).post { Toast.makeText(context.applicationContext, text, Toast.LENGTH_LONG).show() }
      return
    }
    val builder = builder(context, FOCUS).setContentTitle(text).setAutoCancel(true)
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    post(context, null, CONFIRM_ID, builder.setTimeoutAfter(6000).build())
  }

  fun clock(context: Context, at: Long): String = DateFormat.getTimeFormat(context).format(Date(at))

  // ----- calls ------------------------------------------------------------------------------

  /** How an incoming call shows in the shade. */
  enum class Call(val channel: String, val opensScreen: Boolean) {
    /** Opens the ringing screen on a locked phone, and is a banner on one in use. */
    NORMAL(CALLS, true),

    /** A banner, also on the lock screen: Android shows none there for a note that could open a screen. */
    BANNER(CALLS, false),
    ON_SCREEN(CALLS_ON_SCREEN, false),
    LOUD(CALLS_LOUD, true),
  }

  /** The incoming call. */
  fun call(context: Context, alarm: Alarm, look: Call): Notification {
    val now = Clock.now()
    val words = Store.words(context)
    val screen = CallActivity.pending(context, alarm, answer = false)
    val answer = CallActivity.pending(context, alarm, answer = true)
    val decline = press(context, alarm, "decline")
    val title = alarm.title(now, words)
    val builder = builder(context, look.channel)
      .setCategory(Notification.CATEGORY_CALL)
      .setVisibility(Notification.VISIBILITY_PUBLIC)
      .setOngoing(true)
      .setContentIntent(screen)
    if (look.opensScreen) builder.setFullScreenIntent(screen, true)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      val caller = Person.Builder()
        .setName(title)
        .setImportant(true)
        .setIcon(Icon.createWithResource(context, context.applicationInfo.icon))
        .build()
      builder
        .setContentText(alarm.body(now, words).ifEmpty { words["calling"] })
        .setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
        .setStyle(Notification.CallStyle.forIncomingCall(caller, decline, answer))
    } else {
      builder
        .setContentTitle(words["calling"])
        .setContentText(title)
        .addAction(button(context, words["decline"], decline))
        .addAction(button(context, words["answer"], answer))
    }
    return builder.build()
  }

  fun postLoudCall(context: Context, alarm: Alarm): Boolean {
    val note = call(context, alarm, Call.LOUD)
    note.flags = note.flags or Notification.FLAG_INSISTENT
    return post(context, null, RING_ID, note)
  }

  /** `again`: that a second call comes, or nothing; `why`: what kept this one from ringing. */
  fun missedCall(context: Context, alarm: Alarm, again: String, why: String = "") {
    val now = Clock.now()
    val words = Store.words(context)
    val title = alarm.title(now, words)
    val body = alarm.body(now, words)
    // folded, a phone shows a single line: what it was about, and what comes next
    val line = listOf(short(title), again.ifEmpty { body }).filter { it.isNotEmpty() }.joinToString(" · ")
    val all = listOf(title, body, listOf(why, again).filter { it.isNotEmpty() }.joinToString(" ")).filter { it.isNotEmpty() }.joinToString("\n")
    val builder = builder(context, REMINDERS)
      .setGroup(tag(alarm))
      .setContentTitle(words["missed"])
      .setContentText(line)
      .setStyle(Notification.BigTextStyle().bigText(all))
      .setContentIntent(openApp(context, alarm, "open", alarm.url))
      .setAutoCancel(true)
      .setCategory(if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) Notification.CATEGORY_MISSED_CALL else Notification.CATEGORY_CALL)
      .setVisibility(Notification.VISIBILITY_PUBLIC)
      .addExtras(Bundle().apply { putString(GROUP, alarm.group) })
      .addAction(button(context, words["call_back"], CallActivity.pending(context, alarm, answer = true)))
      .addAction(button(context, words["ok"], press(context, alarm, "ok")))
    post(context, tag(alarm), NOTE_ID, builder.build())
  }

  /** A long name cut after a whole word. */
  private fun short(name: String): String =
    if (name.length <= NAME_LENGTH) name else name.take(NAME_LENGTH).substringBeforeLast(' ').trimEnd(',', '.', ':', '-', ' ') + "…"

  // ----- the running session ---------------------------------------------------------------------

  /** {block_id, title, body, ends_at}: a countdown in the shade while a session runs. */
  fun focus(context: Context, session: JSONObject) {
    val words = Store.words(context)
    val ends = session.optLong("ends_at")
    val block = session.text("block_id")
    val alarm = Alarm(JSONObject().put("id", "$block:focus").put("block_id", block).put("kind", "focus").put("starts_at", ends).put("url", "deepwork://focus/$block"))
    val builder = builder(context, FOCUS)
      .setContentTitle(session.text("title"))
      .setContentText(session.text("body"))
      .setContentIntent(openApp(context, alarm, "open", alarm.url))
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setCategory(Notification.CATEGORY_PROGRESS)
      .setVisibility(Notification.VISIBILITY_PUBLIC)
      .setShowWhen(true)
      .setWhen(ends)
      .setUsesChronometer(true)
      .setChronometerCountDown(true)
      .addAction(button(context, words["finish"], openApp(context, alarm, "finish", "deepwork://focus/$block?finish=1")))
      .addAction(button(context, words["extend"], press(context, alarm, "extend")))
    // gone when its time is up, also when the app is closed by then
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) builder.setTimeoutAfter(max(1000, ends - Clock.now() + 1000))
    post(context, null, FOCUS_ID, builder.build())
  }

  fun hideFocus(context: Context) {
    manager(context)?.cancel(FOCUS_ID)
  }

  fun hideAll(context: Context) {
    manager(context)?.cancelAll()
  }

  // ----- what a tap does ---------------------------------------------------------------------------

  private fun action(context: Context, alarm: Alarm, id: String, label: String, url: String): Notification.Action =
    button(context, label, if (url.isNotEmpty()) openApp(context, alarm, id, url) else press(context, alarm, id))

  private fun button(context: Context, label: String, intent: PendingIntent): Notification.Action =
    Notification.Action.Builder(Icon.createWithResource(context, R.drawable.deepwork_mark), label, intent).build()

  /** Handled by ButtonReceiver, without opening the app. */
  private fun press(context: Context, alarm: Alarm, button: String): PendingIntent = PendingIntent.getBroadcast(
    context,
    0,
    ButtonReceiver.intent(context, alarm, button),
    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
  )

  /** Opens the app at `url`; the alarm in the extras counts as answered (see OpenedFromNote). */
  private fun openApp(context: Context, alarm: Alarm, button: String, url: String): PendingIntent = PendingIntent.getActivity(
    context,
    "$button ${alarm.id}".hashCode(),
    Intent(Intent.ACTION_VIEW, Uri.parse(url))
      .setPackage(context.packageName)
      .putExtra(OpenedFromNote.ALARM, alarm.id)
      .putExtra(OpenedFromNote.GROUP, alarm.group)
      .putExtra(OpenedFromNote.BUTTON, button)
      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
  )
}
