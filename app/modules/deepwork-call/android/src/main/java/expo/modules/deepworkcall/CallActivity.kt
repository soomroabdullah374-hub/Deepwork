package expo.modules.deepworkcall

import android.app.KeyguardManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.AudioDeviceInfo
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.util.Log
import android.view.KeyEvent
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.FrameLayout
import androidx.core.view.WindowCompat
import com.facebook.react.ReactActivity
import org.json.JSONObject
import kotlin.math.ceil

/**
 * The call, from ringing to hanging up, also over the lock screen without unlocking. The
 * ringing screen is drawn here, so it is there at once; the conversation is the app's own
 * (the "DeepworkCall" screen in index.js), loaded underneath while it still rings.
 */
class CallActivity : ReactActivity() {
  private enum class Phase { RINGING, ANSWERED, TALKING }

  private var alarm: Alarm? = null
  private var phase = Phase.RINGING
  private var shown = false
  private var loaded = false
  private var cover: RingingView? = null
  private var quietVolume = -1
  private var raisedVolume = -1
  private var sound: AudioFocusRequest? = null

  override fun onCreate(savedInstanceState: Bundle?) {
    overLockScreen()
    super.onCreate(null)
    darkBars()
    val next = alarmOf(intent)
    if (next == null || savedInstanceState != null) {
      // started again by Android after the call was over
      finish()
      return
    }
    current = this
    setContentView(FrameLayout(this))
    open(next, intent.getBooleanExtra(ANSWER, false))
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    val next = alarmOf(intent) ?: return
    val answer = intent.getBooleanExtra(ANSWER, false)
    when {
      isFinishing || phase != Phase.RINGING -> return
      next.id == alarm?.id -> if (answer) answer()
      else -> open(next, answer)
    }
  }

  override fun onResume() {
    super.onResume()
    shown = true
    if (phase == Phase.RINGING) RingService.screen(up = true)
  }

  override fun onStop() {
    super.onStop()
    shown = false
    if (phase == Phase.RINGING && !isFinishing) RingService.screen(up = false)
  }

  private fun open(next: Alarm, answered: Boolean) {
    alarm = next
    phase = Phase.RINGING
    val now = Clock.now()
    val words = Store.words(this)
    val view = RingingView(this, next.title(now, words), next.body(now, words), words, ::answer, ::decline, ::later, { close(null) })
    val root = findViewById<ViewGroup>(android.R.id.content).getChildAt(0) as ViewGroup
    cover?.let(root::removeView)
    root.addView(view, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
    cover = view
    if (answered) answer()
    // The conversation gets ready while it rings. The short wait lets the ringing screen draw first.
    view.postDelayed(::load, if (answered) 50 else 400)
    if (!answered && RingService.ringing?.id != next.id) {
      // the ringing ended before this screen was up
      view.postDelayed({ if (phase == Phase.RINGING && RingService.ringing?.id != next.id) finish() }, 1500)
    }
  }

  private fun load() {
    if (loaded || isFinishing) return
    loaded = true
    try {
      val react = reactDelegate ?: return
      react.loadApp("DeepworkCall")
      val view = react.reactRootView ?: return
      (findViewById<ViewGroup>(android.R.id.content).getChildAt(0) as ViewGroup)
        .addView(view, 0, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
    } catch (e: Exception) {
      Log.e(TAG, "the conversation could not load", e)
    }
  }

  private fun answer() {
    val call = alarm ?: return
    if (phase != Phase.RINGING) return
    phase = Phase.ANSWERED
    // before the ringing gives the sound back
    holdSound()
    RingService.answered(this, call)
    makeAudible()
    cover?.connecting()
    Bridge.tell("call")
    // if the conversation never comes up, the app itself is the next best thing
    cover?.postDelayed(
      {
        if (phase == Phase.ANSWERED && !isFinishing) {
          Store.log(this, call, "failed", "the conversation did not open")
          close(call.url)
        }
      },
      GIVE_UP_MS,
    )
  }

  private fun decline() {
    alarm?.let { RingService.decline(this, it) }
    finish()
  }

  private fun later() {
    alarm?.let { RingService.later(this, it) }
    finish()
  }

  /** The conversation is on screen: it takes over from the ringing view. */
  private fun ready() {
    if (phase != Phase.ANSWERED) return
    phase = Phase.TALKING
    val view = cover ?: return
    cover = null
    view.animate().alpha(0f).setDuration(220).withEndAction { (view.parent as? ViewGroup)?.removeView(view) }.start()
  }

  /** The end of the call. With a `url` the app opens there, after unlocking if needed. */
  private fun close(url: String?) {
    if (isFinishing) return
    val open = url?.takeIf { it.isNotEmpty() }?.let {
      Intent(Intent.ACTION_VIEW, Uri.parse(it)).setPackage(packageName).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }
    val keyguard = getSystemService(KeyguardManager::class.java)
    if (open != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && keyguard?.isKeyguardLocked == true) {
      keyguard.requestDismissKeyguard(
        this,
        object : KeyguardManager.KeyguardDismissCallback() {
          override fun onDismissSucceeded() = leave(open)

          override fun onDismissError() = leave(open)

          override fun onDismissCancelled() = leave(null)
        },
      )
    } else {
      leave(open)
    }
  }

  private fun leave(open: Intent?) {
    if (open != null) startActivity(open)
    finish()
  }

  override fun finish() {
    if (phase != Phase.RINGING) alarm?.let { Store.log(this, it, "ended") }
    phase = Phase.RINGING
    restoreVolume()
    giveSoundBack()
    super.finish()
    Bridge.tell("call")
  }

  override fun onDestroy() {
    if (current === this) current = null
    super.onDestroy()
  }

  /** While it rings, back does nothing; after that it is the conversation's. */
  @Deprecated("Deprecated in Java")
  override fun onBackPressed() {
    when (phase) {
      Phase.RINGING -> return
      Phase.ANSWERED -> close(null)
      Phase.TALKING -> @Suppress("DEPRECATION") super.onBackPressed()
    }
  }

  override fun onKeyDown(keyCode: Int, event: KeyEvent): Boolean {
    if (phase == Phase.RINGING && (keyCode == KeyEvent.KEYCODE_VOLUME_DOWN || keyCode == KeyEvent.KEYCODE_VOLUME_UP)) {
      RingService.quiet()
      return true
    }
    return super.onKeyDown(keyCode, event)
  }

  private fun overLockScreen() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
      setShowWhenLocked(true)
      setTurnScreenOn(true)
    } else {
      @Suppress("DEPRECATION")
      window.addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON)
    }
    window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
  }

  /** Light signs on the dark call. React Native picks them by the phone's own theme. */
  private fun darkBars() {
    @Suppress("DEPRECATION")
    window.navigationBarColor = RingingView.BACKGROUND
    WindowCompat.getInsetsController(window, window.decorView).apply {
      isAppearanceLightStatusBars = false
      isAppearanceLightNavigationBars = false
    }
  }

  /** The voice uses the media volume, which is often turned right down. Put back afterwards. */
  private fun makeAudible() {
    volumeControlStream = AudioManager.STREAM_MUSIC
    val audio = getSystemService(AudioManager::class.java) ?: return
    val headset = audio.getDevices(AudioManager.GET_DEVICES_OUTPUTS).any { it.type in HEADSETS }
    val max = audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC)
    val now = audio.getStreamVolume(AudioManager.STREAM_MUSIC)
    if (headset || now >= ceil(max * 0.4)) return
    try {
      val louder = ceil(max * 0.6).toInt()
      audio.setStreamVolume(AudioManager.STREAM_MUSIC, louder, 0)
      quietVolume = now
      raisedVolume = louder
    } catch (e: SecurityException) {
      Log.w(TAG, "the volume could not be changed", e)
    }
  }

  /** Music and videos stay paused for the whole call. */
  private fun holdSound() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val request = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
      .setAudioAttributes(
        AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build(),
      )
      .setOnAudioFocusChangeListener { }
      .build()
    getSystemService(AudioManager::class.java)?.requestAudioFocus(request)
    sound = request
  }

  private fun giveSoundBack() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    sound?.let { getSystemService(AudioManager::class.java)?.abandonAudioFocusRequest(it) }
    sound = null
  }

  private fun restoreVolume() {
    if (quietVolume < 0) return
    val audio = getSystemService(AudioManager::class.java) ?: return
    try {
      // unless you changed it yourself during the call
      if (audio.getStreamVolume(AudioManager.STREAM_MUSIC) == raisedVolume) {
        audio.setStreamVolume(AudioManager.STREAM_MUSIC, quietVolume, 0)
      }
    } catch (e: SecurityException) {
      Log.w(TAG, "the volume could not be put back", e)
    }
    quietVolume = -1
  }

  internal companion object {
    private const val ALARM = "alarm"
    private const val ANSWER = "answer"
    private const val GIVE_UP_MS = 30_000L
    private val HEADSETS = setOf(
      AudioDeviceInfo.TYPE_WIRED_HEADSET,
      AudioDeviceInfo.TYPE_WIRED_HEADPHONES,
      AudioDeviceInfo.TYPE_BLUETOOTH_A2DP,
      AudioDeviceInfo.TYPE_USB_HEADSET,
    )

    private var current: CallActivity? = null

    /** You are speaking with DeepWork right now. */
    val talking: Boolean
      get() = current?.let { it.phase != Phase.RINGING && !it.isFinishing } ?: false

    /** What the call on screen is about. */
    val group: String?
      get() = current?.takeIf { !it.isFinishing }?.alarm?.group

    /** The person sees it. */
    val visible: Boolean
      get() = current?.shown == true

    /** For the app's side of the call: {phase, alarm}, or null when there is none. */
    fun state(): String? {
      val screen = current?.takeIf { !it.isFinishing } ?: return null
      val alarm = screen.alarm ?: return null
      return JSONObject().put("phase", if (screen.phase == Phase.RINGING) "ringing" else "answered").put("alarm", alarm.json).toString()
    }

    fun ready() {
      current?.let { it.runOnUiThread(it::ready) }
    }

    fun end(url: String?) {
      current?.let { screen -> screen.runOnUiThread { screen.close(url) } }
    }

    /** Missed, declined or answered elsewhere: the ringing screen goes away. */
    fun ringingEnded() {
      current?.let { if (it.phase == Phase.RINGING && !it.isFinishing) it.finish() }
    }

    private fun alarmOf(intent: Intent?): Alarm? = intent?.getStringExtra(ALARM)?.let { Alarm.parse(it) }

    fun intent(context: Context, alarm: Alarm, answer: Boolean): Intent = Intent(context, CallActivity::class.java)
      .setData(Uri.fromParts("deepwork-call", "${if (answer) "answer" else "ring"} ${alarm.id}", null))
      .putExtra(ALARM, alarm.json.toString())
      .putExtra(ANSWER, answer)
      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_NO_USER_ACTION)

    fun pending(context: Context, alarm: Alarm, answer: Boolean): PendingIntent = PendingIntent.getActivity(
      context,
      0,
      intent(context, alarm, answer),
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
  }
}
