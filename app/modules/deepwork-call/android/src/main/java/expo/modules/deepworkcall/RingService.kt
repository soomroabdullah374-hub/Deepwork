package expo.modules.deepworkcall

import android.app.KeyguardManager
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.MediaPlayer
import android.media.RingtoneManager
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.os.VibrationEffect
import android.os.Vibrator
import android.util.Log

/**
 * Rings like a phone call: ringtone, vibration, a lit screen and the ringing screen, until you
 * answer, decline, or 50 seconds have passed. It plays the ringtone itself, so it is heard even
 * when the phone does not let the ringing screen open.
 */
class RingService : Service() {
  private val handler = Handler(Looper.getMainLooper())
  private var alarm: Alarm? = null
  private var player: MediaPlayer? = null
  private var wake: PowerManager.WakeLock? = null
  private var screenOff: BroadcastReceiver? = null
  private var focus: AudioFocusRequest? = null

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val next = intent?.getStringExtra(ALARM)?.let { Alarm.parse(it) }
    val ringing = alarm
    when {
      ringing != null -> if (next != null && next.id != ringing.id) ringLater(this, next)
      next == null -> stop()
      else -> start(next, intent.getStringExtra(SOURCE) ?: "")
    }
    return START_NOT_STICKY
  }

  private fun start(next: Alarm, source: String) {
    alarm = next
    current = this
    coming = null
    val power = getSystemService(PowerManager::class.java)
    val inUse = power?.isInteractive == true && getSystemService(KeyguardManager::class.java)?.isKeyguardLocked != true
    // with DeepWork open the ringing screen comes at once: no banner over it
    val straight = inUse && App.inFront
    if (!toForeground(next, if (straight) Notes.Call.ON_SCREEN else Notes.Call.NORMAL)) {
      // the phone refused a call from the background: the notification rings instead
      alarm = null
      current = null
      ringByNote(this, next, source)
      stopSelf()
      return
    }
    Store.call(this, next.group)
    if (inUse) {
      lightUp(power)
    } else {
      // The note opens the ringing screen, and that lights the phone. Lit from here at the same
      // moment, Android could take the phone to be in use and lay a banner over that screen.
      handler.postDelayed({ lightUp(power) }, LIGHT_MS)
    }
    if (!inUse || straight) handler.postDelayed(::screenKeptBack, SCREEN_MS)
    takeFocus()
    val sound = ringtone()
    vibrate()
    Store.log(this, next, "rang", listOf(source, sound, if (inUse) "phone in use" else "screen off").filter { it.isNotEmpty() }.joinToString(", "))
    handler.postDelayed({ if (alarm?.id == next.id) unanswered() }, RING_MS)
    // Pressing the power button quiets it, as on any phone call. (Not in the first moment: the
    // screen may just have been going off when the call came.)
    val from = SystemClock.elapsedRealtime() + 1500
    screenOff = object : BroadcastReceiver() {
      override fun onReceive(context: Context, intent: Intent) {
        if (SystemClock.elapsedRealtime() > from) quiet()
      }
    }.also { registerReceiver(it, IntentFilter(Intent.ACTION_SCREEN_OFF)) }
    // The notification opens the ringing screen when the phone is locked. In use, its banner is
    // enough, unless DeepWork itself is open or banners are switched off.
    if (!inUse || straight || Notes.channelState(this, Notes.CALLS) != "ok") {
      try {
        startActivity(CallActivity.intent(this, next, answer = false))
      } catch (e: Exception) {
        Log.w(TAG, "the ringing screen could not open", e)
      }
    }
  }

  /** Some makers have a switch of their own that keeps the ringing screen off the lock screen. */
  private fun screenKeptBack() {
    val ringing = alarm ?: return
    if (CallActivity.visible) return
    Store.log(this, ringing, "no_screen")
    toForeground(ringing, Notes.Call.BANNER)
  }

  private fun showOnScreen(up: Boolean) {
    val ringing = alarm ?: return
    val locked = getSystemService(KeyguardManager::class.java)?.isKeyguardLocked == true
    when {
      up -> toForeground(ringing, Notes.Call.ON_SCREEN)
      // left with the power button: the phone stays dark
      getSystemService(PowerManager::class.java)?.isInteractive != true -> return
      else -> toForeground(ringing, if (locked) Notes.Call.BANNER else Notes.Call.NORMAL)
    }
  }

  private fun toForeground(alarm: Alarm, look: Notes.Call): Boolean = try {
    val note = Notes.call(this, alarm, look)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      startForeground(Notes.RING_ID, note, ServiceInfo.FOREGROUND_SERVICE_TYPE_PHONE_CALL)
    } else {
      startForeground(Notes.RING_ID, note)
    }
    true
  } catch (e: Exception) {
    Log.w(TAG, "could not ring in the foreground", e)
    false
  }

  /** Music and videos pause while it rings; a real phone call coming in quiets it. */
  private fun takeFocus() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val request = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
      .setAudioAttributes(attributes())
      .setOnAudioFocusChangeListener({ if (it < 0) quiet() }, handler)
      .build()
    getSystemService(AudioManager::class.java)?.requestAudioFocus(request)
    focus = request
  }

  private fun giveFocusBack() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    focus?.let { getSystemService(AudioManager::class.java)?.abandonAudioFocusRequest(it) }
    focus = null
  }

  private fun lightUp(power: PowerManager?) {
    @Suppress("DEPRECATION")
    wake = power?.newWakeLock(PowerManager.SCREEN_BRIGHT_WAKE_LOCK or PowerManager.ACQUIRE_CAUSES_WAKEUP, "deepwork:ring")
      ?.apply { acquire(RING_MS + 5000) }
  }

  private fun attributes(): AudioAttributes = AudioAttributes.Builder()
    .setUsage(if (onSilentToo(this)) AudioAttributes.USAGE_ALARM else AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
    .build()

  /** Your own ringtone, or DeepWork's when it can't be read. Says what will be heard. */
  private fun ringtone(): String {
    val audio = getSystemService(AudioManager::class.java)
    val chosen = try {
      RingtoneManager.getActualDefaultRingtoneUri(this, RingtoneManager.TYPE_RINGTONE)
    } catch (_: Exception) {
      null
    }
    val own = Uri.parse("android.resource://$packageName/${R.raw.deepwork_ring}")
    for (uri in listOfNotNull(chosen, own)) {
      val next = MediaPlayer()
      try {
        next.setAudioAttributes(attributes())
        next.setDataSource(this, uri)
        next.isLooping = true
        next.prepare()
        next.start()
        player = next
        break
      } catch (e: Exception) {
        Log.w(TAG, "could not play $uri", e)
        next.release()
      }
    }
    return when {
      onSilentToo(this) -> "loud"
      audio?.ringerMode == AudioManager.RINGER_MODE_SILENT -> "phone on silent"
      audio?.ringerMode == AudioManager.RINGER_MODE_VIBRATE -> "phone on vibrate"
      audio?.getStreamVolume(AudioManager.STREAM_RING) == 0 -> "ring volume at zero"
      player == null -> "no ringtone"
      else -> ""
    }
  }

  private fun vibrate() {
    val silent = getSystemService(AudioManager::class.java)?.ringerMode == AudioManager.RINGER_MODE_SILENT
    if (silent && !onSilentToo(this)) return
    val vibrator = vibrator() ?: return
    if (!vibrator.hasVibrator()) return
    @Suppress("DEPRECATION")
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      vibrator.vibrate(VibrationEffect.createWaveform(VIBRATION, 0), attributes())
    } else {
      vibrator.vibrate(VIBRATION, 0, attributes())
    }
  }

  @Suppress("DEPRECATION")
  private fun vibrator() = getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator

  /** Stops the sound and vibration; the call can still be answered. */
  fun quiet() {
    try {
      player?.stop()
    } catch (_: IllegalStateException) {
      // never started
    }
    player?.release()
    player = null
    vibrator()?.cancel()
  }

  private fun unanswered() {
    val ringing = alarm ?: return
    giveUp(this, ringing)
    stop()
  }

  /** The end of the ringing, for whatever reason. */
  private fun stop() {
    handler.removeCallbacksAndMessages(null)
    quiet()
    giveFocusBack()
    alarm = null
    if (current === this) current = null
    screenOff?.let { unregisterReceiver(it) }
    screenOff = null
    wake?.let { if (it.isHeld) it.release() }
    wake = null
    @Suppress("DEPRECATION")
    stopForeground(true)
    stopSelf()
    CallActivity.ringingEnded()
  }

  override fun onDestroy() {
    if (alarm != null) stop()
    super.onDestroy()
  }

  internal companion object {
    private const val ALARM = "alarm"
    private const val SOURCE = "source"
    private const val AGAIN_AFTER = 5 * MINUTE

    /** How long a call waits for the one before it. */
    private const val WAIT = 2 * MINUTE

    /** The service starts within moments, or not at all. */
    private const val COMING_MS = 10_000L
    const val RING_MS = 50_000L
    private const val LIGHT_MS = 800L
    private const val SCREEN_MS = 3_000L
    val VIBRATION = longArrayOf(0, 900, 700, 900, 1500)

    private var current: RingService? = null
    private var loudCall: Alarm? = null
    private var coming: Alarm? = null
    private var comingSince = 0L

    /** The call that is ringing now, or about to. */
    val ringing: Alarm?
      get() = current?.alarm ?: loudCall ?: coming?.takeIf { SystemClock.elapsedRealtime() - comingSince < COMING_MS }

    fun onSilentToo(context: Context) = Store.settings(context).optBoolean("ring_on_silent")

    fun ring(context: Context, alarm: Alarm, source: String) {
      if (CallActivity.talking || ringing != null) return ringLater(context, alarm)
      if (onAnotherCall(context)) {
        Store.log(context, alarm, "busy", source)
        val again = again(context, alarm)
        Notes.missedCall(context, alarm, listOf(Store.words(context)["busy"], again).filter { it.isNotEmpty() }.joinToString(" "))
        return
      }
      val intent = Intent(context, RingService::class.java).putExtra(ALARM, alarm.json.toString()).putExtra(SOURCE, source)
      try {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) context.startForegroundService(intent) else context.startService(intent)
        coming = alarm
        comingSince = SystemClock.elapsedRealtime()
      } catch (e: Exception) {
        Log.w(TAG, "the phone refused to start the call", e)
        ringByNote(context, alarm, source)
      }
    }

    /** "Call me": it rings at once, or within seconds when the app was left meanwhile. */
    fun askedFor(context: Context, alarm: Alarm) {
      // tapped twice
      if (CallActivity.talking || ringing != null) return
      if (App.inFront) return ring(context, alarm, "asked for")
      // from behind other apps Android only lets an alarm start a call
      Store.add(context, alarm)
      Alarms.arm(context)
    }

    /** The backup: a notification that rings by itself. */
    private fun ringByNote(context: Context, alarm: Alarm, source: String) {
      val shown = Notes.postLoudCall(context, alarm)
      Store.log(context, alarm, if (shown) "rang" else "hidden", "backup, $source")
      if (!shown) return
      Store.call(context, alarm.group)
      loudCall = alarm
      val app = context.applicationContext
      Handler(Looper.getMainLooper()).postDelayed({ if (loudCall?.id == alarm.id) giveUp(app, alarm) }, RING_MS)
    }

    /** One call at a time: this one comes when the other is over, as long as it is of use. */
    private fun ringLater(context: Context, alarm: Alarm) {
      Store.log(context, alarm, "together")
      val at = Clock.now() + WAIT
      if (at > alarm.until) return
      Store.add(context, alarm.again(at, "w") { put("until", alarm.until) })
      Alarms.arm(context)
    }

    /** Never rings into a real phone or video call. */
    private fun onAnotherCall(context: Context): Boolean = when (context.getSystemService(AudioManager::class.java)?.mode) {
      AudioManager.MODE_IN_CALL, AudioManager.MODE_IN_COMMUNICATION, AudioManager.MODE_RINGTONE -> true
      else -> false
    }

    private fun giveUp(context: Context, alarm: Alarm) {
      endLoudCall(context)
      Store.log(context, alarm, "missed")
      Notes.missedCall(context, alarm, again(context, alarm))
    }

    /** One more try after five minutes, unless it is switched off or was already the second. */
    private fun again(context: Context, alarm: Alarm): String {
      if (alarm.second || !Store.settings(context).optBoolean("call_twice", true)) return ""
      Store.add(
        context,
        alarm.again(Clock.now() + AGAIN_AFTER, "2-") {
          put("second", true)
          put("unless_answered", true)
        },
      )
      Alarms.arm(context)
      return Store.words(context)["missed_again"]
    }

    private fun endLoudCall(context: Context) {
      if (loudCall == null) return
      loudCall = null
      Notes.manager(context)?.cancel(Notes.RING_ID)
      CallActivity.ringingEnded()
    }

    /** Answered: the ringing stops and nothing of this group rings again. */
    fun answered(context: Context, alarm: Alarm) {
      Store.answer(context, alarm.group)
      Store.log(context, alarm, "answered")
      Notes.hide(context, alarm)
      end(context, alarm)
    }

    fun decline(context: Context, alarm: Alarm) {
      Store.answer(context, alarm.group)
      Store.log(context, alarm, "declined")
      end(context, alarm)
    }

    /** "Remind me in 10 min" on the ringing screen: it calls again then. */
    fun later(context: Context, alarm: Alarm) {
      val at = Clock.now() + 10 * MINUTE
      Store.add(context, alarm.again(at, "l"))
      Store.log(context, alarm, "later")
      Alarms.arm(context)
      Notes.confirm(context, Store.words(context)["reminding"].replace("{time}", Notes.clock(context, at)))
      end(context, alarm)
    }

    fun quiet() {
      current?.quiet()
    }

    /** The ringing screen has come up, or was left while it still rings. */
    fun screen(up: Boolean) {
      current?.showOnScreen(up)
    }

    private fun end(context: Context, alarm: Alarm) {
      if (current?.alarm?.id == alarm.id) current?.stop()
      if (loudCall?.id == alarm.id) endLoudCall(context)
    }
  }
}
