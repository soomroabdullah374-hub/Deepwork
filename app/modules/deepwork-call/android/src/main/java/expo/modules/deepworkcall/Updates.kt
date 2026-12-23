package expo.modules.deepworkcall

import android.app.PendingIntent
import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.content.pm.PackageInstaller.SessionParams
import android.net.Uri
import android.os.Build
import android.os.PersistableBundle
import android.util.Log
import androidx.core.content.FileProvider
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import kotlin.concurrent.thread

/** A newer DeepWork, as src/lib/update.ts found it. */
internal class NewVersion(val json: JSONObject) {
  val code = json.getLong("code")
  val url: String = json.getString("url")
  val size = json.getLong("size")
  val sha256: String = json.getString("sha256")

  companion object {
    fun parse(text: String) = NewVersion(JSONObject(text))
  }
}

/**
 * New versions of the app itself: fetches the file, makes sure it is the one that was released,
 * and hands it to Android. Android asks before it puts it in place; from Android 12 on it lets
 * an app that may install apps update itself without asking.
 */
internal object Updates {
  private const val JOB = 4711
  private const val TRIES = 4

  /** Between two tries, longer each time (ms). */
  var wait = 1_000L

  /** How much of the file is there. */
  @Volatile
  var fetched = 0L
    private set

  @Suppress("DEPRECATION")
  fun installed(context: Context): JSONObject {
    val info = context.packageManager.getPackageInfo(context.packageName, 0)
    val code = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) info.longVersionCode else info.versionCode.toLong()
    return JSONObject().put("code", code).put("version", info.versionName)
  }

  private fun isNewer(context: Context, version: NewVersion) = version.code > installed(context).getLong("code")

  private fun folder(context: Context) = File(context.cacheDir, "update")

  fun file(context: Context, version: NewVersion) = File(folder(context), "DeepWork-${version.code}.apk")

  /** Fetches it, from where an earlier try stopped. "ok" when the right file is there, else what is wrong (index.ts). */
  @Synchronized
  fun fetch(context: Context, version: NewVersion): String {
    val file = file(context, version)
    folder(context).mkdirs()
    folder(context).listFiles()?.filter { it != file }?.forEach { it.delete() }
    if (file.length() > version.size) file.delete()
    fetched = file.length()
    // Android makes a copy of its own
    if (folder(context).usableSpace < version.size * 2 - fetched) return "space"
    var tries = 0
    while (file.length() < version.size) {
      val before = file.length()
      try {
        load(version, file)
      } catch (e: IOException) {
        Log.i(TAG, "the new version stops at ${file.length()} of ${version.size}: ${e.message}")
        tries = if (file.length() > before) 1 else tries + 1
        if (tries == TRIES) return "offline"
        Thread.sleep(tries * wait)
      }
    }
    if (hash(file) == version.sha256) return "ok"
    file.delete()
    return "damaged"
  }

  private fun load(version: NewVersion, file: File) {
    val link = URL(version.url).openConnection() as HttpURLConnection
    link.connectTimeout = 15_000
    link.readTimeout = 30_000
    if (file.length() > 0) link.setRequestProperty("Range", "bytes=${file.length()}-")
    try {
      val goesOn = when (val answer = link.responseCode) {
        HttpURLConnection.HTTP_OK -> false
        HttpURLConnection.HTTP_PARTIAL -> true
        else -> throw IOException("answer $answer")
      }
      fetched = if (goesOn) file.length() else 0
      var told = fetched
      link.inputStream.use { from ->
        FileOutputStream(file, goesOn).use { to ->
          val piece = ByteArray(64 * 1024)
          while (fetched <= version.size) {
            val n = from.read(piece)
            if (n < 0) break
            to.write(piece, 0, n)
            fetched += n
            // every hundredth part is often enough for the bar on screen
            if (fetched - told >= version.size / 100) {
              told = fetched
              Bridge.tell("update")
            }
          }
        }
      }
      if (fetched < version.size) throw IOException("cut off")
    } finally {
      link.disconnect()
    }
  }

  private fun hash(file: File): String {
    val sha = MessageDigest.getInstance("SHA-256")
    file.inputStream().use { from ->
      val piece = ByteArray(64 * 1024)
      while (true) {
        val n = from.read(piece)
        if (n < 0) break
        sha.update(piece, 0, n)
      }
    }
    return sha.digest().joinToString("") { "%02x".format(it) }
  }

  /** Android's own page asks whether to put it in place, and opens the new version afterwards. */
  fun ask(context: Context, version: NewVersion): Boolean = try {
    val file: Uri = FileProvider.getUriForFile(context, "${context.packageName}.deepwork.update", file(context, version))
    context.startActivity(
      Intent(Intent.ACTION_VIEW)
        .setDataAndType(file, "application/vnd.android.package-archive")
        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK),
    )
    true
  } catch (e: Exception) {
    Log.w(TAG, "Android's page for the update did not open", e)
    false
  }

  // ----- without a question ---------------------------------------------------------------------

  /** Whether DeepWork may update itself without asking; null where Android always asks (before 12). */
  fun allowed(context: Context): Boolean? =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) context.packageManager.canRequestPackageInstalls() else null

  /** Has it come by itself, on Wi-Fi while the phone lies still. False: this phone does not do that. */
  fun whenIdle(context: Context, version: NewVersion): Boolean {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return false
    val jobs = context.getSystemService(JobScheduler::class.java) ?: return false
    if (allowed(context) != true || !isNewer(context, version)) {
      jobs.cancel(JOB)
      return false
    }
    if (jobs.getPendingJob(JOB)?.extras?.getLong("code") == version.code) return true
    val job = JobInfo.Builder(JOB, ComponentName(context, UpdateJob::class.java))
      .setRequiredNetworkType(JobInfo.NETWORK_TYPE_UNMETERED)
      .setRequiresDeviceIdle(true)
      .setRequiresBatteryNotLow(true)
      .setPersisted(true)
      .setExtras(
        PersistableBundle().apply {
          putLong("code", version.code)
          putString("version", version.json.toString())
        },
      )
      .build()
    return jobs.schedule(job) == JobScheduler.RESULT_SUCCESS
  }

  /** Fetches it and puts it in place. True: that did not work out, try again later. */
  fun comeByItself(context: Context, version: NewVersion): Boolean {
    if (allowed(context) != true || !isNewer(context, version)) return false
    val fetch = fetch(context, version)
    if (fetch != "ok") return fetch == "offline"
    if (!calm(context)) return true
    replace(context, version)
    return false
  }

  /** An update ends the app for a moment: not during a call or a session, or shortly before something is due. */
  fun calm(context: Context): Boolean {
    val now = Clock.now()
    return !App.inFront && RingService.ringing == null && !CallActivity.talking &&
      Store.plan(context).none { it.at > now && (it.group.endsWith("@run") || it.group.endsWith("@break")) } &&
      Store.armed(context).values.none { it in now - 2 * MINUTE..now + 30 * MINUTE }
  }

  /** When this works, Android ends the app and tells the new one (SystemReceiver). */
  private fun replace(context: Context, version: NewVersion) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return
    val file = file(context, version)
    val installer = context.packageManager.packageInstaller
    val how = SessionParams(SessionParams.MODE_FULL_INSTALL).apply {
      setAppPackageName(context.packageName)
      setSize(file.length())
      setRequireUserAction(SessionParams.USER_ACTION_NOT_REQUIRED)
    }
    installer.openSession(installer.createSession(how)).use { session ->
      session.openWrite("DeepWork", 0, file.length()).use { to ->
        file.inputStream().use { it.copyTo(to) }
        session.fsync(to)
      }
      session.commit(
        PendingIntent.getBroadcast(
          context, 0, Intent(context, UpdateReceiver::class.java),
          // Android adds how it went
          PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE,
        ).intentSender,
      )
    }
  }

  /** The new version runs: its file has done its work. */
  fun clean(context: Context) {
    folder(context).deleteRecursively()
  }
}

/** Lends the fetched file to Android's installer, and to nobody else. */
class UpdateFiles : FileProvider()

/** The phone lies still and has Wi-Fi. */
class UpdateJob : JobService() {
  override fun onStartJob(job: JobParameters): Boolean {
    val version = job.extras.getString("version")?.let(NewVersion::parse) ?: return false
    thread(name = "deepwork-update") {
      var again = false
      safely("the update") { again = Updates.comeByItself(this, version) }
      jobFinished(job, again)
    }
    return true
  }

  /** The phone is in use again, or away from its Wi-Fi: the next time goes on from there. */
  override fun onStopJob(job: JobParameters): Boolean = true
}

/** How an update that was to come by itself went. */
class UpdateReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
    Log.i(TAG, "update: $status ${intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE) ?: ""}")
    if (status != PackageInstaller.STATUS_PENDING_USER_ACTION) return
    // This phone wants to ask after all. The app does that at a better time, with a note.
    safely("an update that has to ask") {
      context.packageManager.packageInstaller.abandonSession(intent.getIntExtra(PackageInstaller.EXTRA_SESSION_ID, 0))
    }
  }
}
