package expo.modules.deepworkcall

import android.app.Activity
import android.app.AlarmManager
import android.app.Application
import android.app.KeyguardManager
import android.app.Notification
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.media.AudioManager
import android.net.Uri
import android.os.Bundle
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowAlarmManager
import org.robolectric.shadows.ShadowPowerManager
import org.robolectric.shadows.ShadowToast
import java.time.Duration

/** Android 11 (the phones DeepWork was first made for) and 14, which is much stricter. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [30, 34], application = Application::class, shadows = [StrictNotifications::class])
class PhoneTest {
  private val app: Application get() = RuntimeEnvironment.getApplication()
  private val alarms get() = shadowOf(app.getSystemService(AlarmManager::class.java))
  private val notes get() = shadowOf(app.getSystemService(NotificationManager::class.java))
  private val now get() = Clock.now()
  private val evening = 1_798_000_000_000L // some evening; every test starts here

  @Before
  fun start() {
    SystemClock.setCurrentTimeMillis(evening)
    Clock.now = SystemClock::uptimeMillis
    ShadowAlarmManager.setCanScheduleExactAlarms(true)
    ShadowPowerManager.clearWakeLocks()
    Notes.channels(app)
  }

  @After
  fun stop() {
    StrictNotifications.broken = false
    RingService.ringing?.let { RingService.decline(app, it) }
    Alarms.clear(app)
    Store.clear(app)
  }

  private fun alarm(id: String, inMin: Int, mode: String = "notify", change: JSONObject.() -> Unit = {}): JSONObject =
    JSONObject()
      .put("id", id)
      .put("kind", if (mode == "call") "call" else "lead")
      .put("mode", mode)
      .put("at", evening + inMin * MINUTE)
      .put("until", evening + 40 * MINUTE)
      .put("starts_at", evening + 40 * MINUTE)
      .put("title", "Exam prep")
      .put("body", "Starts in {in}")
      .put("url", "deepwork://today")
      .put("group", "b1@1")
      .put("block_id", "b1")
      .put("strong", true)
      .apply(change)

  private fun plan(vararg alarms: JSONObject, settings: JSONObject = JSONObject(), groups: Set<String> = setOf("b1@1", "b2@1")) {
    Store.setPlan(app, JSONArray(alarms.toList()), settings, groups)
    Alarms.arm(app)
  }

  /** Time passes; alarms that come due are delivered as Android would, `first` before others of its moment. */
  private fun pass(minutes: Int, seconds: Int = 0, first: String? = null) {
    val end = now + minutes * MINUTE + seconds * 1000
    val id = { it: ShadowAlarmManager.ScheduledAlarm -> shadowOf(it.operation).savedIntent.data?.schemeSpecificPart }
    while (true) {
      val next = alarms.scheduledAlarms.filter { it.triggerAtTime <= end }.minWithOrNull(compareBy({ it.triggerAtTime }, { id(it) != first }))
      // in short steps: a call that ends can set another alarm
      val step = minOf(next?.triggerAtTime ?: end, end, now + 10_000)
      if (step > now) {
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(step - now))
        continue
      }
      if (next == null) break
      val intent = shadowOf(next.operation).savedIntent
      app.getSystemService(AlarmManager::class.java).cancel(next.operation!!)
      AlarmReceiver().onReceive(app, intent)
      startServices()
    }
  }

  /** Robolectric only records service starts, so the ringing one is run here. */
  private fun startServices() {
    while (true) {
      val intent = shadowOf(app).nextStartedService ?: break
      started += intent.component?.className.orEmpty().substringAfterLast('.')
      if (intent.component?.className == RingService::class.java.name) {
        Robolectric.buildService(RingService::class.java, intent).create().startCommand(0, 1)
      }
    }
  }

  private val started = mutableListOf<String>()
  private val history get() = JSONArray(Store.history(app)).objects().map { "${it.text("id")} ${it.text("what")}" }
  private val queue get() = JSONArray(Store.queue(app)).objects().map { "${it.text("type")} ${it.text("block_id")} ${it.optInt("minutes")}" }

  private val shown: List<Notification> get() = notes.allNotifications.filter { it.channelId == Notes.REMINDERS || it.channelId == Notes.UPDATES }
  private fun Notification.title() = extras.getCharSequence(Notification.EXTRA_TITLE).toString()
  private fun Notification.text() = extras.getCharSequence(Notification.EXTRA_TEXT).toString()
  private fun Notification.press(label: String) {
    val intent = shadowOf(actions.first { it.title == label }.actionIntent).savedIntent
    ButtonReceiver().onReceive(app, intent)
    startServices()
  }

  // ----- setting alarms -------------------------------------------------------------------------

  @Test
  fun `every alarm in the plan is set with Android, strong ones as alarm clocks`() {
    plan(alarm("a", 10), alarm("b", 20) { put("strong", false) }, alarm("c", 30, "call"))
    val set = alarms.scheduledAlarms.sortedBy { it.triggerAtTime }
    assertEquals(listOf(10, 20, 30), set.map { ((it.triggerAtTime - evening) / MINUTE).toInt() })
    assertEquals(listOf(true, false, true), set.map { it.alarmClockInfo != null })
    assertTrue(set.all { it.type == AlarmManager.RTC_WAKEUP })
  }

  @Test
  @Config(sdk = [34])
  fun `without the exact alarm permission they are still set, if less exactly`() {
    ShadowAlarmManager.setCanScheduleExactAlarms(false)
    plan(alarm("a", 10), alarm("c", 30, "call"))
    assertEquals(2, alarms.scheduledAlarms.size)
    assertFalse(Checks.read(app).getBoolean("exact_alarms"))
  }

  @Test
  fun `two alarms in the same minute both go off`() {
    plan(alarm("a", 10), alarm("z", 10) { put("group", "b2@1") })
    pass(10)
    assertEquals(2, shown.size)
  }

  @Test
  fun `two notes stay apart, a bundle would hide their buttons`() {
    plan(alarm("a", 10), alarm("z", 10) { put("group", "b2@1") }, alarm("c", 25, "call") { put("group", "b3@1").put("block_id", "b3") }, groups = setOf("b1@1", "b2@1", "b3@1"))
    pass(27) // nobody answers
    assertEquals(listOf("b1@1", "b2@1", "b3@1"), shown.map { it.group }.sorted())
    assertTrue(shown.none { it.silent() })
  }

  @Test
  fun `one that came due while the phone was starting goes off at once`() {
    plan(alarm("a", 10))
    held(10)
    SystemReceiver().onReceive(app, Intent(Intent.ACTION_BOOT_COMPLETED))
    pass(0)
    assertEquals(listOf("a shown"), history)
  }

  @Test
  fun `a new plan takes the old alarms away`() {
    plan(alarm("a", 10), alarm("b", 20))
    plan(alarm("b", 20), alarm("c", 25))
    assertEquals(listOf(20, 25), alarms.scheduledAlarms.map { ((it.triggerAtTime - evening) / MINUTE).toInt() }.sorted())
  }

  @Test
  fun `after a restart every alarm is set again`() {
    plan(alarm("a", 10), alarm("b", 20))
    alarms.scheduledAlarms.toList().forEach { app.getSystemService(AlarmManager::class.java).cancel(it.operation!!) }
    SystemReceiver().onReceive(app, Intent(Intent.ACTION_BOOT_COMPLETED))
    assertEquals(2, alarms.scheduledAlarms.size)
  }

  @Test
  fun `trouble with one thing does not cost you the alarms`() {
    plan(alarm("a", 10))
    alarms.scheduledAlarms.toList().forEach { app.getSystemService(AlarmManager::class.java).cancel(it.operation!!) }
    StrictNotifications.broken = true
    SystemReceiver().onReceive(app, Intent(Intent.ACTION_BOOT_COMPLETED))
    assertEquals(1, alarms.scheduledAlarms.size)
  }

  @Test
  fun `a very long plan is set in parts, nearest first`() {
    plan(*(1..400).map { alarm("x$it", it) }.toTypedArray())
    assertEquals(250, alarms.scheduledAlarms.size)
    assertEquals(evening + MINUTE, alarms.scheduledAlarms.minOf { it.triggerAtTime })
    pass(30)
    assertEquals(evening + 280 * MINUTE, alarms.scheduledAlarms.maxOf { it.triggerAtTime })
  }

  // ----- reminders --------------------------------------------------------------------------------

  @Test
  fun `a reminder shows at its minute with the time that is left`() {
    plan(alarm("a", 10))
    pass(9)
    assertEquals(0, shown.size)
    pass(1)
    assertEquals("Exam prep", shown.single().title())
    assertEquals("Starts in 30 min", shown.single().text())
    assertEquals(listOf("a shown"), history)
  }

  @Test
  fun `the server's copy of a reminder does nothing after the phone's own`() {
    plan(alarm("a", 10))
    pass(10)
    notes.setNotificationsEnabled(true)
    app.getSystemService(NotificationManager::class.java).cancelAll()
    Alarms.goOff(app, Store.find(app, "a")!!, "push")
    assertEquals(0, shown.size)
    assertEquals(listOf("a shown"), history)
  }

  @Test
  fun `one note per session, the newest`() {
    plan(alarm("a", 10), alarm("start", 40) { put("title", "Time for Exam prep").put("until", evening + 100 * MINUTE) })
    pass(40)
    assertEquals("Time for Exam prep", shown.single().title())
  }

  @Test
  fun `the countdown of a running session leaves when its time is up`() {
    val ends = evening + 20 * MINUTE
    val session = JSONObject().put("block_id", "b1").put("title", "Exam prep").put("body", "Until 9 PM").put("ends_at", ends)
    Notes.focus(app, session)
    val note = notes.allNotifications.single { it.channelId == Notes.FOCUS }
    assertTrue(note.extras.getBoolean(Notification.EXTRA_SHOW_CHRONOMETER))
    // by itself, also if nothing else happens
    assertTrue(note.timeoutAfter in 20 * MINUTE..21 * MINUTE)
    plan(alarm("end:b1", 20) { put("kind", "end").put("group", "b1@run").put("until", ends + 60 * MINUTE).put("title", "Time's up") }, groups = setOf("b1@run"))
    pass(20)
    assertEquals(listOf("Time's up"), notes.allNotifications.map { it.extras.getString(Notification.EXTRA_TITLE) })
  }

  @Test
  fun `the app's words are used`() {
    val urdu = JSONObject().put("words", JSONObject().put("min", "منٹ"))
    plan(alarm("a", 10) { put("body", "{in} میں شروع") }, settings = urdu)
    pass(10)
    assertEquals("30 منٹ میں شروع", shown.single().text())
  }

  @Test
  fun `with notifications off it is written down, not lost silently`() {
    plan(alarm("a", 10))
    notes.setNotificationsEnabled(false)
    pass(10)
    assertEquals(listOf("a hidden"), history)
  }

  // ----- calls ---------------------------------------------------------------------------------------

  private fun missable(change: JSONObject.() -> Unit = {}) =
    alarm("c", 30, "call") { put("unless_answered", true); change() }

  private fun seenButton(json: JSONObject) = json.put(
    "buttons",
    JSONArray()
      .put(JSONObject().put("id", "ok").put("label", "I'm ready"))
      .put(JSONObject().put("id", "again").put("label", "In 10 min"))
      .put(JSONObject().put("id", "skip").put("label", "Skip")),
  )

  @Test
  fun `a missed reminder is followed by a call`() {
    plan(alarm("a", 10), missable())
    pass(30)
    assertEquals("c", RingService.ringing?.id)
    val call = notes.allNotifications.single { it.channelId == Notes.CALLS }
    assertNotNull(call.fullScreenIntent)
    assertEquals(Notification.CATEGORY_CALL, call.category)
    assertEquals(2, call.actions.size)
  }

  @Test
  fun `no call when the reminder was seen`() {
    plan(seenButton(alarm("a", 10)), missable())
    pass(10)
    shown.single().press("I'm ready")
    assertEquals(0, shown.size)
    pass(20)
    assertNull(RingService.ringing)
    assertEquals("c not_needed", history.last())
  }

  @Test
  fun `a call that should always come comes`() {
    plan(seenButton(alarm("a", 10)), alarm("c", 30, "call"))
    pass(10)
    shown.single().press("I'm ready")
    pass(20)
    assertEquals("c", RingService.ringing?.id)
  }

  @Test
  fun `an unanswered call leaves a note and rings once more`() {
    plan(missable())
    pass(30, 55)
    assertNull(RingService.ringing)
    assertEquals("Missed call from DeepWork", shown.single().title())
    // folded, a phone shows this one line: what it was about, and that a second call comes
    assertEquals("Exam prep · I'll call again in 5 min.", shown.single().text())
    pass(6)
    assertEquals(listOf("c rang", "c missed", "c#2-29966697 rang", "c#2-29966697 missed").map { it.substringBefore('#') + it.substringAfterLast(' ') }, history.map { it.substringBefore('#') + it.substringAfterLast(' ') })
    pass(10)
    assertEquals(4, history.size)
    assertEquals(0, alarms.scheduledAlarms.size)
    assertEquals("Exam prep · Starts in 3 min", shown.single().text()) // and that was the last one
  }

  @Test
  fun `a long name leaves room for what comes next`() {
    plan(alarm("c", 30, "call") { put("title", "Read chapter three of the history book and take notes") })
    pass(30, 55)
    assertEquals("Read chapter three of… · I'll call again in 5 min.", shown.single().text())
    assertTrue(shown.single().extras.getCharSequence(Notification.EXTRA_BIG_TEXT).toString().startsWith("Read chapter three of the history book and take notes\n"))
  }

  @Test
  fun `called again after the start, it no longer says in how many minutes`() {
    plan(alarm("c", 25, "call") { put("starts_at", evening + 26 * MINUTE).put("body_now", "It's time, 8:00–9:00 PM") })
    pass(25, 5)
    assertEquals("Starts in 1 min", RingService.ringing!!.body(now, Store.words(app)))
    pass(6)
    assertEquals("It's time, 8:00–9:00 PM", RingService.ringing!!.body(now, Store.words(app)))
  }

  @Test
  fun `asked for in the app, a call rings at once and only once`() {
    screen(on = true)
    val open = Robolectric.buildActivity(Activity::class.java).get()
    App.onActivityStarted(open)
    RingService.askedFor(app, askedFor("now-1"))
    RingService.askedFor(app, askedFor("now-2")) // tapped twice
    startServices()
    App.onActivityStopped(open)
    assertEquals("now-1", RingService.ringing?.id)
    assertEquals(CallActivity::class.java.name, shadowOf(app).nextStartedActivity.component?.className)
    RingService.decline(app, RingService.ringing!!)
    pass(5)
    assertEquals(listOf("now-1 rang", "now-1 declined"), history)
  }

  @Test
  fun `asked for and the app left meanwhile, the phone rings all the same`() {
    RingService.askedFor(app, askedFor("now-1"))
    // from behind other apps Android only lets an alarm start a call
    assertNull(RingService.ringing)
    assertNotNull(alarms.scheduledAlarms.single().alarmClockInfo)
    pass(0, 5)
    assertEquals("now-1", RingService.ringing?.id)
  }

  private fun askedFor(id: String) = Alarm(alarm(id, 0, "call") { put("kind", "daily_call").put("group", "") })

  @Test
  fun `answering stops the ringing and there is no second call`() {
    plan(missable())
    pass(30, 5)
    RingService.answered(app, RingService.ringing!!)
    assertNull(RingService.ringing)
    pass(20)
    assertEquals(listOf("c rang", "c answered"), history)
  }

  private fun declineOnBanner() {
    val call = notes.allNotifications.single { it.channelId == Notes.CALLS }
    ButtonReceiver().onReceive(app, shadowOf(call.actions[0].actionIntent).savedIntent)
  }

  @Test
  fun `declining is an answer`() {
    plan(missable())
    pass(30, 5)
    declineOnBanner()
    assertNull(RingService.ringing)
    pass(20)
    assertEquals(listOf("c rang", "c pressed", "c declined"), history)
  }

  private val ringNote: Notification? get() = notes.getNotification(Notes.RING_ID)

  /** The power button: Android tells every app that the screen went off. */
  private fun screen(on: Boolean, locked: Boolean = !on) {
    shadowOf(app.getSystemService(PowerManager::class.java)).turnScreenOn(on)
    shadowOf(app.getSystemService(KeyguardManager::class.java)).setKeyguardLocked(locked)
  }

  @Test
  fun `the ringing screen has no banner over it, and one again when it is left`() {
    plan(missable())
    pass(30)
    assertEquals(Notes.CALLS, ringNote?.channelId)
    RingService.screen(up = true)
    assertEquals(Notes.CALLS_ON_SCREEN, ringNote?.channelId)
    assertNull(ringNote?.fullScreenIntent)
    RingService.screen(up = false)
    assertEquals(Notes.CALLS, ringNote?.channelId)
    assertNotNull(ringNote?.fullScreenIntent)
    assertEquals("c", RingService.ringing?.id)
  }

  @Test
  fun `the power button leaves the phone dark`() {
    plan(missable())
    pass(30)
    RingService.screen(up = true)
    screen(on = false)
    RingService.screen(up = false)
    assertEquals(Notes.CALLS_ON_SCREEN, ringNote?.channelId)
  }

  @Test
  fun `a dark phone is lit by the ringing screen first, and then kept lit`() {
    screen(on = false)
    plan(missable())
    pass(30)
    assertNull(ShadowPowerManager.getLatestWakeLock())
    pass(0, 1)
    assertTrue(ShadowPowerManager.getLatestWakeLock().isHeld)
    RingService.decline(app, RingService.ringing!!)
    assertFalse(ShadowPowerManager.getLatestWakeLock().isHeld)
  }

  @Test
  fun `a locked phone that keeps the ringing screen back gets a banner with the buttons`() {
    screen(on = false)
    plan(missable())
    pass(30, 5)
    assertEquals(listOf("c rang", "c no_screen"), history)
    // Android shows no banner on the lock screen for a note that could open a screen
    assertNull(ringNote?.fullScreenIntent)
    assertEquals(Notes.CALLS, ringNote?.channelId)
    assertEquals(2, ringNote?.actions?.size)
  }

  @Test
  fun `with DeepWork open the ringing screen comes without a banner`() {
    screen(on = true)
    val open = Robolectric.buildActivity(Activity::class.java).get()
    App.onActivityStarted(open)
    plan(missable())
    pass(30)
    App.onActivityStopped(open)
    assertEquals(Notes.CALLS_ON_SCREEN, ringNote?.channelId)
    // it could not open after all
    pass(0, 5)
    assertEquals(Notes.CALLS, ringNote?.channelId)
    assertEquals(2, ringNote?.actions?.size)
  }

  @Test
  fun `a phone in use only gets the banner, and nothing is wrong with that`() {
    screen(on = true)
    plan(missable())
    pass(30, 5)
    assertEquals(listOf("c rang"), history)
    assertNotNull(ringNote?.fullScreenIntent)
  }

  @Test
  fun `remind me in 10 minutes rings again`() {
    plan(missable())
    pass(30, 5)
    RingService.later(app, RingService.ringing!!)
    assertNull(RingService.ringing)
    pass(10)
    assertNotNull(RingService.ringing)
    assertTrue(RingService.ringing!!.id.startsWith("c#l"))
  }

  @Test
  fun `never rings into a real phone call`() {
    app.getSystemService(AudioManager::class.java).mode = AudioManager.MODE_IN_CALL
    plan(missable())
    pass(30)
    assertNull(RingService.ringing)
    assertEquals("Missed call from DeepWork", shown.single().title())
    app.getSystemService(AudioManager::class.java).mode = AudioManager.MODE_NORMAL
    pass(5)
    assertNotNull(RingService.ringing)
  }

  // ----- the call that stands by for the start, and "It's time" ------------------------------------------

  private val start get() = evening + 40 * MINUTE

  /** Rings when it starts, unless a call about it has rung before. */
  private fun standby(change: JSONObject.() -> Unit = {}) =
    alarm("c0", 40, "call") { put("unless_called", true).put("until", start + 30 * MINUTE); change() }

  private fun itsTime(change: JSONObject.() -> Unit = {}) =
    alarm("s", 40) { put("kind", "start").put("title", "It's time").put("until", start + 60 * MINUTE); change() }

  /** Shown without a sound or a banner of its own. */
  private fun Notification.silent() = group != null && groupAlertBehavior == Notification.GROUP_ALERT_SUMMARY

  @Test
  fun `the usual day, a notification, a call and it's time`() {
    plan(alarm("a", 10), alarm("c", 25, "call"), standby(), itsTime())
    pass(10)
    assertEquals("Starts in 30 min", shown.single().text())
    assertFalse(shown.single().silent())
    pass(15, 5)
    assertEquals("c", RingService.ringing?.id)
    RingService.answered(app, RingService.ringing!!)
    pass(15)
    assertNull(RingService.ringing)
    assertEquals("It's time", shown.single().title())
    assertFalse(shown.single().silent())
    assertEquals(listOf("a shown", "c rang", "c answered", "c0 not_needed", "s shown"), history)
  }

  private fun ringsAtTheStart(first: String) {
    plan(standby(), itsTime())
    pass(40, first = first)
    assertEquals("c0", RingService.ringing?.id)
    // the ringtone is what you hear; the note lies ready under it
    assertEquals("It's time", shown.single().title())
    assertTrue(shown.single().silent())
    assertEquals(listOf("c0 rang", "s shown"), history.sorted())
  }

  @Test
  fun `added too late for the call before it, it rings when it starts`() = ringsAtTheStart(first = "c0")

  @Test
  fun `also when Android brings the note's alarm before the call's`() = ringsAtTheStart(first = "s")

  @Test
  fun `answering the call at the start takes its note away`() {
    plan(standby(), itsTime())
    pass(40, 5)
    RingService.answered(app, RingService.ringing!!)
    assertEquals(0, shown.size)
  }

  @Test
  fun `declining it leaves the note, to start from there`() {
    plan(standby(), itsTime())
    pass(40, 5)
    declineOnBanner()
    assertNull(RingService.ringing)
    assertEquals("It's time", shown.single().title())
  }

  @Test
  fun `one missed before it starts does not ring a third time`() {
    plan(alarm("c", 25, "call"), standby(), itsTime())
    pass(39)
    assertEquals(listOf("rang", "missed", "rang", "missed"), history.map { it.substringAfterLast(' ') })
    pass(1)
    assertNull(RingService.ringing)
    assertEquals("It's time", shown.single().title())
    assertFalse(shown.single().silent())
  }

  @Test
  fun `a call that never got to ring is made up for at the start`() {
    app.getSystemService(AudioManager::class.java).mode = AudioManager.MODE_IN_CALL
    plan(alarm("c", 25, "call"), standby(), itsTime())
    pass(39)
    assertEquals(listOf("busy", "busy"), history.map { it.substringAfterLast(' ') })
    app.getSystemService(AudioManager::class.java).mode = AudioManager.MODE_NORMAL
    pass(1)
    assertEquals("c0", RingService.ringing?.id)
  }

  @Test
  fun `asked for again, the start call does come again`() {
    plan(standby(), itsTime())
    pass(40, 5)
    RingService.later(app, RingService.ringing!!)
    pass(10)
    assertTrue(RingService.ringing!!.id.startsWith("c0#l"))
  }

  @Test
  fun `two calls at the same moment both ring, one after the other`() {
    plan(alarm("c", 25, "call"), alarm("d", 25, "call") { put("group", "b2@1").put("block_id", "b2") })
    pass(25, 5, first = "c")
    assertEquals("c", RingService.ringing?.id)
    RingService.answered(app, RingService.ringing!!)
    assertNull(RingService.ringing)
    pass(2)
    assertTrue(RingService.ringing!!.id.startsWith("d#"))
    RingService.answered(app, RingService.ringing!!)
    pass(10)
    assertEquals(listOf("c rang", "d together", "c answered", "d rang", "d answered"), history.map { it.substringBefore(' ').substringBefore('#') + " " + it.substringAfterLast(' ') })
  }

  @Test
  fun `a waiting call gives up when it is of no use any more`() {
    plan(alarm("c", 25, "call"), alarm("d", 25, "call") { put("group", "b2@1").put("until", evening + 26 * MINUTE) })
    pass(35, first = "c")
    assertEquals(listOf("d together"), history.filter { it.startsWith("d") })
  }

  // ----- buttons ---------------------------------------------------------------------------------------

  /** A reminder of your own: nothing on the calendar. */
  private fun own(id: String, inMin: Int, mode: String = "notify", change: JSONObject.() -> Unit = {}) = alarm(id, inMin, mode) {
    put("group", "custom:r1@1").remove("block_id")
    put("buttons", JSONArray().put(JSONObject().put("id", "ok").put("label", "OK")).put(JSONObject().put("id", "done").put("label", "Done")))
    change()
  }

  private fun ownDay() = arrayOf(own("a", 10), own("c", 25, "call"), own("c0", 40, "call") { put("unless_called", true) }, own("s", 40))

  @Test
  fun `done with a reminder of your own, nothing more comes about it`() {
    val groups = setOf("custom:r1@1")
    plan(*ownDay(), groups = groups)
    pass(10)
    shown.single().press("Done")
    assertEquals(0, shown.size)
    assertEquals(emptyList<String>(), queue)
    // the app knows nothing of it, and its next plan still has the rest
    plan(*ownDay(), groups = groups)
    pass(60)
    assertNull(RingService.ringing)
    assertEquals(0, shown.size)
    assertEquals(listOf("a shown", "a pressed"), history)
  }

  @Test
  fun `ok leaves the call and it's time to come`() {
    plan(*ownDay(), groups = setOf("custom:r1@1"))
    pass(10)
    shown.single().press("OK")
    pass(15)
    assertEquals("c", RingService.ringing?.id)
  }

  @Test
  fun `done on the call ends it too`() {
    plan(*ownDay(), groups = setOf("custom:r1@1"))
    pass(25)
    RingService.answered(app, RingService.ringing!!)
    Buttons.finish(app, Store.find(app, "c")!!)
    plan(*ownDay(), groups = setOf("custom:r1@1"))
    pass(60)
    assertEquals(listOf("a shown", "c rang", "c answered", "c pressed"), history)
    assertEquals(0, shown.size)
  }

  @Test
  fun `in 10 minutes shows the reminder again and the call still comes`() {
    plan(seenButton(alarm("a", 10)), missable())
    pass(10)
    shown.single().press("In 10 min")
    assertEquals(0, shown.size)
    pass(10)
    assertEquals("Starts in 20 min", shown.single().text())
    pass(10)
    assertEquals("c", RingService.ringing?.id)
    assertEquals(emptyList<String>(), queue)
  }

  @Test
  fun `skip is queued for the server and silences the session`() {
    plan(seenButton(alarm("a", 10)), missable(), alarm("start", 40))
    pass(10)
    shown.single().press("Skip")
    assertEquals(listOf("skip b1 0"), queue)
    assertTrue(started.contains("SyncService"))
    pass(60)
    assertNull(RingService.ringing)
    assertEquals(0, shown.size)
  }

  @Test
  fun `10 minutes later moves the session on the phone at once`() {
    plan(
      alarm("start", 40) {
        put("title", "Time for Exam prep").put("until", evening + 100 * MINUTE)
        put("buttons", JSONArray().put(JSONObject().put("id", "snooze").put("label", "10 min later")))
      },
    )
    pass(40)
    shown.single().press("10 min later")
    assertEquals(listOf("snooze b1 10"), queue)
    assertEquals(0, shown.size)
    pass(10)
    assertEquals("Time for Exam prep", shown.single().title())
  }

  @Test
  fun `a pressed button says what it did, over the open app or on the lock screen`() {
    val again = "I'll remind you again at ${Notes.clock(app, evening + 20 * MINUTE)}"
    val words = JSONObject().put("words", JSONObject().put("reminding", "I'll remind you again at {time}"))
    val confirmed = { notes.allNotifications.filter { it.channelId == Notes.FOCUS }.map { it.title() } }

    screen(on = true, locked = false)
    plan(seenButton(alarm("a", 10)), settings = words)
    pass(10)
    shown.single().press("In 10 min")
    shadowOf(Looper.getMainLooper()).idle()
    assertEquals(again, ShadowToast.getTextOfLatestToast())
    assertEquals(emptyList<String>(), confirmed())

    ShadowToast.reset()
    screen(on = true, locked = true)
    pass(10)
    shown.single().press("In 10 min")
    shadowOf(Looper.getMainLooper()).idle()
    assertNull(ShadowToast.getLatestToast())
    assertEquals(listOf("I'll remind you again at ${Notes.clock(app, evening + 30 * MINUTE)}"), confirmed())
  }

  @Test
  fun `put off for longer than was left, a reminder says that it's time`() {
    plan(seenButton(alarm("a", 10) { put("starts_at", evening + 15 * MINUTE).put("title", "Gym in {in}").put("title_now", "It's time: Gym") }))
    pass(10)
    assertEquals("Gym in 5 min", shown.single().title())
    shown.single().press("In 10 min")
    pass(10)
    assertEquals("It's time: Gym", shown.single().title())
  }

  @Test
  fun `moved from the note before it, a session comes back with its new time`() {
    plan(
      alarm("lead", 10) {
        put("title", "Exam prep in {in}").put("title_now", "It's time: Exam prep").put("body", "8:00–9:00 PM · Chapter 3")
        put("buttons", JSONArray().put(JSONObject().put("id", "snooze").put("label", "10 min later")))
      },
    )
    pass(10)
    shown.single().press("10 min later")
    pass(40)
    assertEquals("It's time: Exam prep", shown.single().title())
    assertEquals(Notes.clock(app, evening + 50 * MINUTE), shown.single().text())
  }

  @Test
  fun `the app's next plan replaces what the phone added for a moved session`() {
    plan(alarm("start", 40) { put("until", evening + 100 * MINUTE); put("buttons", JSONArray().put(JSONObject().put("id", "snooze").put("label", "Later"))) })
    pass(40)
    shown.single().press("Later")
    assertEquals(1, alarms.scheduledAlarms.size)
    plan(alarm("start2", 50) { put("group", "b1@2") }, groups = setOf("b1@2"))
    assertEquals(listOf("start2"), Store.plan(app).map { it.id })
    assertEquals(1, alarms.scheduledAlarms.size)
  }

  @Test
  fun `queued buttons go once the app has sent them`() {
    plan(seenButton(alarm("a", 10)))
    pass(10)
    shown.single().press("Skip")
    val ids = JSONArray(Store.queue(app)).objects().map { it.text("id") }
    Store.dequeue(app, ids.toSet())
    assertEquals(emptyList<String>(), queue)
  }

  // ----- when the phone got in the way ----------------------------------------------------------------------

  /** Time passes without Android delivering anything, as when the app was stopped. */
  private fun held(minutes: Int) {
    alarms.scheduledAlarms.toList().forEach { app.getSystemService(AlarmManager::class.java).cancel(it.operation!!) }
    shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(minutes * MINUTE))
  }

  @Test
  fun `a reminder the phone held back is shown late if it still helps`() {
    plan(alarm("a", 10), alarm("b", 15))
    held(20)
    SystemReceiver().onReceive(app, Intent(Intent.ACTION_BOOT_COMPLETED))
    assertEquals("Starts in 20 min", shown.single().text())
    assertEquals(listOf("a blocked", "b blocked", "b shown"), history)
  }

  @Test
  fun `one that no longer helps is only written down`() {
    plan(alarm("a", 10))
    held(50)
    SystemReceiver().onReceive(app, Intent(Intent.ACTION_BOOT_COMPLETED))
    assertEquals(0, shown.size)
    assertEquals(listOf("a blocked"), history)
  }

  @Test
  fun `opening the app never rings an old call`() {
    plan(missable())
    held(35)
    Alarms.catchUp(app, ring = false)
    startServices()
    assertNull(RingService.ringing)
    assertEquals(listOf("c blocked"), history)
  }

  @Test
  fun `the phone was off when it started, it rings and says so as soon as it is on`() {
    plan(alarm("a", 10), alarm("c", 25, "call"), standby(), itsTime())
    held(45)
    SystemReceiver().onReceive(app, Intent(Intent.ACTION_BOOT_COMPLETED))
    startServices()
    assertEquals("c0", RingService.ringing?.id)
    assertEquals("It's time", shown.single().title())
    assertTrue(shown.single().silent())
  }

  @Test
  fun `when the call came before that, only it's time is left to say`() {
    plan(alarm("c", 25, "call"), standby(), itsTime())
    pass(25, 5)
    RingService.decline(app, RingService.ringing!!)
    held(20)
    SystemReceiver().onReceive(app, Intent(Intent.ACTION_BOOT_COMPLETED))
    startServices()
    assertNull(RingService.ringing)
    assertEquals("It's time", shown.single().title())
    assertEquals(listOf("c0 not_needed", "s blocked", "s shown"), history.takeLast(3))
  }

  @Test
  fun `opening the app after the start says it's time and does not ring`() {
    plan(standby(), itsTime())
    held(45)
    Alarms.catchUp(app, ring = false)
    startServices()
    assertNull(RingService.ringing)
    assertEquals("It's time", shown.single().title())
    assertFalse(shown.single().silent())
  }

  @Test
  fun `an alarm due this very moment survives a new plan`() {
    plan(alarm("a", 10))
    shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(10 * MINUTE + 400))
    plan(alarm("later", 30))
    assertNotNull(Store.find(app, "a"))
    AlarmReceiver().onReceive(app, Intent(AlarmReceiver.DUE).setData(Uri.fromParts("deepwork-alarm", "a", null)))
    assertEquals(1, shown.size)
  }

  @Test
  fun `reminders of sessions that are gone disappear`() {
    plan(alarm("a", 10), alarm("z", 10) { put("group", "b2@1") })
    pass(10)
    assertEquals(2, shown.size)
    Notes.hideOthers(app, setOf("b2@1"))
    assertEquals(1, shown.size)
  }

  @Test
  fun `deleting the account leaves nothing waiting`() {
    plan(alarm("a", 10), alarm("b", 20))
    Alarms.clear(app)
    Store.clear(app)
    assertEquals(0, alarms.scheduledAlarms.size)
    assertEquals(emptyList<Alarm>(), Store.plan(app))
  }

  // ----- which page the app opens on ------------------------------------------------------------------

  private val fromIcon get() = Intent(Intent.ACTION_MAIN)
  private fun link(page: String) = Intent(Intent.ACTION_VIEW, Uri.parse("deepwork://$page"))

  /** What the app is told once its window is in front. `then`: what Android hands over after building the window. */
  private fun openedAt(first: Intent, saved: Bundle? = null, then: Intent? = null): String? {
    val window = Robolectric.buildActivity(Activity::class.java, first).get()
    val opened = OpenedFromNote(app)
    var page: String? = "not known yet"
    opened.onCreate(window, saved)
    Opening.whenKnown { page = it }
    if (then != null) opened.onNewIntent(then)
    assertEquals("not known yet", page)
    opened.onResume(window)
    opened.onPause(window)
    return page
  }

  @Test
  fun `a tapped note opens its page, the app's icon the app`() {
    assertEquals("deepwork://item/1", openedAt(link("item/1")))
    assertEquals("deepwork://item/2?start=1", openedAt(link("item/2?start=1")))
    assertNull(openedAt(fromIcon))
  }

  @Test
  fun `a window that is built again forgets the page it was first opened for`() {
    // Android cleared the app out of memory, or the text size changed: it hands over the first link once more
    assertNull(openedAt(link("item/1"), saved = Bundle()))
    assertNull(openedAt(link("item/1"), saved = Bundle(), then = fromIcon))
    assertEquals("deepwork://item/2", openedAt(link("item/1"), saved = Bundle(), then = link("item/2")))
    // closed with "back" and opened from the recent apps
    assertNull(openedAt(link("item/1").addFlags(Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY)))
  }

  @Test
  fun `asked while the window is in front, the page is known at once`() {
    val window = Robolectric.buildActivity(Activity::class.java, link("item/1")).get()
    val opened = OpenedFromNote(app)
    opened.onCreate(window, null)
    opened.onResume(window)
    var page: String? = null
    Opening.whenKnown { page = it }
    opened.onPause(window)
    assertEquals("deepwork://item/1", page)
  }

  @Test
  fun `the checks can be read on any phone`() {
    val checks = Checks.read(app)
    assertTrue(checks.getBoolean("notifications"))
    assertEquals("ok", checks.getString("calls_channel"))
    assertFalse(checks.has("popups"))
    assertEquals("normal", checks.getString("ringer"))
  }
}
