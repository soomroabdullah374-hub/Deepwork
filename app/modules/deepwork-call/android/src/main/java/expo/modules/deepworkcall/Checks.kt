package expo.modules.deepworkcall

import android.Manifest
import android.app.ActivityManager
import android.app.NotificationManager
import android.app.usage.UsageStatsManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioManager
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.os.SystemClock
import android.provider.Settings
import android.util.Log
import org.json.JSONObject

/**
 * What can keep this phone from ringing, and the settings pages that fix it. Phone makers add
 * switches of their own; where one can be read it is here, the others are up to the person.
 */
internal object Checks {
  fun read(context: Context): JSONObject {
    val audio = context.getSystemService(AudioManager::class.java)
    fun volume(stream: Int) = audio?.let { it.getStreamVolume(stream).toDouble() / it.getStreamMaxVolume(stream).coerceAtLeast(1) } ?: 1.0
    val maker = maker()
    return JSONObject()
      .put("notifications", Notes.allowed(context))
      .put("reminders_channel", Notes.channelState(context, Notes.REMINDERS))
      .put("calls_channel", Notes.channelState(context, Notes.CALLS))
      .put("exact_alarms", Alarms.exactAllowed(context))
      .put("battery", context.getSystemService(PowerManager::class.java)?.isIgnoringBatteryOptimizations(context.packageName) ?: true)
      .put("restricted", restricted(context))
      .put("full_screen", fullScreen(context))
      .put("microphone", context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED)
      .put("maker", maker)
      // null when this phone always asks
      .put("own_updates", Updates.allowed(context))
      // null when this phone has no such switch or does not tell
      .put("popups", if (maker == "vivo") vivoAllows(context, "start_bg_activity") else null)
      .put("lock_screen", if (maker == "vivo") vivoAllows(context, "control_locked_screen_action") else null)
      .put(
        "ringer",
        when (audio?.ringerMode) {
          AudioManager.RINGER_MODE_SILENT -> "silent"
          AudioManager.RINGER_MODE_VIBRATE -> "vibrate"
          else -> "normal"
        },
      )
      .put("ring_volume", volume(AudioManager.STREAM_RING))
      .put("media_volume", volume(AudioManager.STREAM_MUSIC))
      .put("do_not_disturb", doNotDisturb(context))
      .put("bucket", bucket(context))
      .put("started_at", Clock.now() - SystemClock.elapsedRealtime())
      .put("armed", Store.armed(context).size)
  }

  private fun maker(): String {
    val name = "${Build.MANUFACTURER} ${Build.BRAND}".lowercase()
    return when {
      "vivo" in name || "iqoo" in name -> "vivo"
      "xiaomi" in name || "redmi" in name || "poco" in name -> "xiaomi"
      "oppo" in name || "realme" in name || "oneplus" in name -> "oppo"
      "huawei" in name || "honor" in name -> "huawei"
      "samsung" in name -> "samsung"
      else -> "other"
    }
  }

  private fun restricted(context: Context): Boolean =
    Build.VERSION.SDK_INT >= Build.VERSION_CODES.P && context.getSystemService(ActivityManager::class.java)?.isBackgroundRestricted == true

  private fun fullScreen(context: Context): Boolean =
    Build.VERSION.SDK_INT < Build.VERSION_CODES.UPSIDE_DOWN_CAKE || Notes.manager(context)?.canUseFullScreenIntent() == true

  private fun doNotDisturb(context: Context): Boolean = when (Notes.manager(context)?.currentInterruptionFilter) {
    NotificationManager.INTERRUPTION_FILTER_NONE,
    NotificationManager.INTERRUPTION_FILTER_PRIORITY,
    NotificationManager.INTERRUPTION_FILTER_ALARMS,
    -> true
    else -> false
  }

  /** How freely Android lets the app run: active, working_set, frequent, rare or restricted. */
  private fun bucket(context: Context): String? {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P) return null
    val bucket = context.getSystemService(UsageStatsManager::class.java)?.appStandbyBucket ?: return null
    return when {
      bucket <= UsageStatsManager.STANDBY_BUCKET_ACTIVE -> "active"
      bucket <= UsageStatsManager.STANDBY_BUCKET_WORKING_SET -> "working_set"
      bucket <= UsageStatsManager.STANDBY_BUCKET_FREQUENT -> "frequent"
      bucket <= UsageStatsManager.STANDBY_BUCKET_RARE -> "rare"
      else -> "restricted"
    }
  }

  /** Vivo's own per-app switches, off for new apps: 0 means allowed. */
  private fun vivoAllows(context: Context, what: String): Boolean? = try {
    context.contentResolver.query(
      Uri.parse("content://com.vivo.permissionmanager.provider.permission/$what"),
      null,
      "pkgname = ?",
      arrayOf(context.packageName),
      null,
    )?.use { row ->
      val column = row.getColumnIndex("currentstate")
      if (column >= 0 && row.moveToFirst()) row.getInt(column) == 0 else null
    }
  } catch (e: Exception) {
    Log.i(TAG, "$what can't be read: ${e.message}")
    null
  }

  /** Opens the page for one check: "page", or "app" when only DeepWork's own page would open. */
  fun open(context: Context, name: String): String {
    val pages = pages(context, name)
    for (intent in pages) if (start(context, intent)) return "page"
    return if (start(context, details(context))) "app" else "none"
  }

  private fun start(context: Context, intent: Intent): Boolean = try {
    context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    true
  } catch (e: Exception) {
    Log.i(TAG, "no page ${intent.component ?: intent.action}")
    false
  }

  private fun app(context: Context) = Uri.fromParts("package", context.packageName, null)

  private fun details(context: Context) = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, app(context))

  private fun pages(context: Context, name: String): List<Intent> {
    fun since(version: Int, vararg intents: Intent) = if (Build.VERSION.SDK_INT >= version) intents.toList() else emptyList()
    fun channel(id: String) = since(
      Build.VERSION_CODES.O,
      Intent(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS)
        .putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
        .putExtra(Settings.EXTRA_CHANNEL_ID, id),
    )
    return when (name) {
      "notifications" -> since(
        Build.VERSION_CODES.O,
        Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName),
      )
      "reminders_channel" -> channel(Notes.REMINDERS)
      "calls_channel" -> channel(Notes.CALLS)
      "exact_alarms" -> since(Build.VERSION_CODES.S, Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM, app(context)))
      "battery" -> listOf(
        Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, app(context)),
        Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS),
      )
      "full_screen" -> since(
        Build.VERSION_CODES.UPSIDE_DOWN_CAKE,
        Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT, app(context)),
      )
      "own_updates" -> since(Build.VERSION_CODES.O, Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, app(context)))
      "sound" -> listOf(Intent(Settings.ACTION_SOUND_SETTINGS))
      "do_not_disturb" -> listOf(Intent("android.settings.ZEN_MODE_SETTINGS"), Intent(Settings.ACTION_SOUND_SETTINGS))
      "voice" -> listOf(Intent("com.android.settings.TTS_SETTINGS"))
      "popups", "lock_screen" -> permissions(context)
      "autostart" -> autostart()
      "background_power" -> listOf(
        page("com.vivo.abe", "com.vivo.applicationbehaviorengine.ui.ExcessivePowerManagerActivity"),
        page("com.samsung.android.lool", "com.samsung.android.sm.battery.ui.BatteryActivity"),
      )
      else -> emptyList()
    }
  }

  private fun page(owner: String, screen: String) = Intent().setComponent(ComponentName(owner, screen))

  /** The maker's own permission page for this app (Vivo, Xiaomi). */
  private fun permissions(context: Context) = listOf(
    page("com.vivo.permissionmanager", "com.vivo.permissionmanager.activity.SoftPermissionDetailActivity")
      .putExtra("packagename", context.packageName),
    Intent("miui.intent.action.APP_PERM_EDITOR").putExtra("extra_pkgname", context.packageName),
  )

  private fun autostart() = listOf(
    page("com.vivo.permissionmanager", "com.vivo.permissionmanager.activity.BgStartUpManagerActivity"),
    page("com.iqoo.secure", "com.iqoo.secure.ui.phoneoptimize.AddWhiteListActivity"),
    page("com.iqoo.secure", "com.iqoo.secure.ui.phoneoptimize.BgStartUpManager"),
    page("com.miui.securitycenter", "com.miui.permcenter.autostart.AutoStartManagementActivity"),
    page("com.coloros.safecenter", "com.coloros.safecenter.permission.startup.StartupAppListActivity"),
    page("com.coloros.safecenter", "com.coloros.safecenter.startupapp.StartupAppListActivity"),
    page("com.oppo.safe", "com.oppo.safe.permission.startup.StartupAppListActivity"),
    page("com.huawei.systemmanager", "com.huawei.systemmanager.startupmgr.ui.StartupNormalAppListActivity"),
    page("com.huawei.systemmanager", "com.huawei.systemmanager.optimize.process.ProtectActivity"),
  )
}
