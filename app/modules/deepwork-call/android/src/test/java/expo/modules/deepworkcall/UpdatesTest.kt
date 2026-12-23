package expo.modules.deepworkcall

import android.app.AlarmManager
import android.app.Application
import android.app.job.JobInfo
import android.app.job.JobScheduler
import android.content.Intent
import android.content.pm.PackageInstaller
import android.os.SystemClock
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowAlarmManager
import java.io.IOException
import java.net.ServerSocket
import java.net.Socket
import java.security.MessageDigest
import kotlin.concurrent.thread
import kotlin.random.Random

/** Where the new version lies. Its connection can break off, as a phone's does. */
private class Server(private val file: ByteArray) {
  private val door = ServerSocket(0)
  val url = "http://localhost:${door.localPort}/DeepWork.apk"

  /** Where each answer began. */
  val asked = mutableListOf<Int>()

  /** After how many bytes the next answers break off. */
  val cuts = ArrayDeque<Int>()

  /** Whether it can go on in the middle of the file. */
  var goesOn = true

  init {
    thread(isDaemon = true) {
      while (true) {
        val guest = try {
          door.accept()
        } catch (e: IOException) {
          break
        }
        guest.use(::answer)
      }
    }
  }

  private fun answer(guest: Socket) {
    val question = guest.getInputStream().bufferedReader()
    val lines = generateSequence { question.readLine() }.takeWhile { it.isNotEmpty() }.toList()
    val range = lines.firstNotNullOfOrNull { Regex("(?i)range: bytes=(\\d+)-").find(it) }?.groupValues?.get(1)?.toInt()
    val from = range.takeIf { goesOn }
    synchronized(asked) { asked += from ?: 0 }
    val rest = file.copyOfRange(from ?: 0, file.size)
    val head = if (from == null) "200 OK" else "206 Partial Content\r\nContent-Range: bytes $from-${file.size - 1}/${file.size}"
    val out = guest.getOutputStream()
    out.write("HTTP/1.1 $head\r\nContent-Length: ${rest.size}\r\nConnection: close\r\n\r\n".toByteArray())
    out.write(rest, 0, cuts.removeFirstOrNull() ?: rest.size)
    out.flush()
  }

  fun close() = door.close()
}

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [30, 34], application = Application::class)
class UpdatesTest {
  private val app: Application get() = RuntimeEnvironment.getApplication()
  private val file = Random(1).nextBytes(300_000)
  private val server = Server(file)
  private val jobs get() = app.getSystemService(JobScheduler::class.java)
  private val evening = 1_798_000_000_000L

  @Before
  fun start() {
    SystemClock.setCurrentTimeMillis(evening)
    Clock.now = SystemClock::uptimeMillis
    ShadowAlarmManager.setCanScheduleExactAlarms(true)
    Updates.wait = 0
  }

  @After
  fun stop() {
    server.close()
    Bridge.listener = null
    RingService.ringing?.let { RingService.decline(app, it) }
    Alarms.clear(app)
    Store.clear(app)
    Updates.clean(app)
  }

  private fun hash(bytes: ByteArray) = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }

  private fun version(code: Long = 9, change: JSONObject.() -> Unit = {}) = NewVersion(
    JSONObject()
      .put("code", code)
      .put("version", "2.1.0")
      .put("url", server.url)
      .put("size", file.size)
      .put("sha256", hash(file))
      .apply(change),
  )

  private fun mayInstall(yes: Boolean) = shadowOf(app.packageManager).setCanRequestPackageInstalls(yes)
  private val sessions: List<PackageInstaller.SessionInfo> get() = app.packageManager.packageInstaller.mySessions

  private fun due(inMin: Int, group: String = "b1@1") {
    val alarm = JSONObject().put("id", "a$inMin").put("mode", "notify").put("at", Clock.now() + inMin * MINUTE).put("group", group).put("title", "Gym")
    Store.setPlan(app, JSONArray(listOf(alarm)), JSONObject(), setOf(group))
    Alarms.arm(app)
  }

  // ----- the file -------------------------------------------------------------------------------

  @Test
  fun `the new version is fetched once, and the app hears how far it is`() {
    val heard = mutableListOf<Long>()
    Bridge.listener = { if (it == "update") heard += Updates.fetched }
    assertEquals("ok", Updates.fetch(app, version()))
    assertArrayEquals(file, Updates.file(app, version()).readBytes())
    assertEquals(file.size.toLong(), heard.last())
    assertEquals(heard.sorted(), heard)
    // it is there already
    assertEquals("ok", Updates.fetch(app, version()))
    assertEquals(listOf(0), server.asked)
  }

  @Test
  fun `it goes on where the connection broke off`() {
    server.cuts += listOf(100_000, 50_000)
    assertEquals("ok", Updates.fetch(app, version()))
    assertEquals(listOf(0, 100_000, 150_000), server.asked)
    assertArrayEquals(file, Updates.file(app, version()).readBytes())
  }

  @Test
  fun `it starts again where the server can't go on in the middle`() {
    server.goesOn = false
    server.cuts += 100_000
    assertEquals("ok", Updates.fetch(app, version()))
    assertEquals(listOf(0, 0), server.asked)
    assertArrayEquals(file, Updates.file(app, version()).readBytes())
  }

  @Test
  fun `without internet it says so, and keeps what is there for the next time`() {
    val gone = version { put("url", "http://localhost:1/DeepWork.apk") }
    assertEquals("offline", Updates.fetch(app, gone))
    Updates.file(app, gone).writeBytes(file.copyOf(100_000))
    assertEquals("offline", Updates.fetch(app, gone))
    assertEquals("ok", Updates.fetch(app, version()))
    assertEquals(listOf(100_000), server.asked)
  }

  @Test
  fun `a file that is not the released one is thrown away`() {
    val other = version { put("sha256", "00".repeat(32)) }
    assertEquals("damaged", Updates.fetch(app, other))
    assertFalse(Updates.file(app, other).exists())
    // more of it than there should be
    val longer = version { put("size", file.size - 1000).put("sha256", hash(file.copyOf(file.size - 1000))) }
    assertEquals("damaged", Updates.fetch(app, longer))
    assertFalse(Updates.file(app, longer).exists())
  }

  @Test
  fun `a full phone says so before anything is fetched`() {
    assertEquals("space", Updates.fetch(app, version { put("size", Long.MAX_VALUE / 4) }))
    assertEquals(emptyList<Int>(), server.asked)
  }

  @Test
  fun `the file of an older version makes room`() {
    assertEquals("ok", Updates.fetch(app, version(8)))
    assertEquals("ok", Updates.fetch(app, version(9)))
    assertFalse(Updates.file(app, version(8)).exists())
    assertTrue(Updates.file(app, version(9)).exists())
  }

  @Test
  fun `once the new version runs its file goes, and the alarms are set again`() {
    due(40)
    Updates.fetch(app, version())
    app.getSystemService(AlarmManager::class.java).let { all -> shadowOf(all).scheduledAlarms.toList().forEach { all.cancel(it.operation!!) } }
    SystemReceiver().onReceive(app, Intent(Intent.ACTION_MY_PACKAGE_REPLACED))
    assertFalse(Updates.file(app, version()).exists())
    assertEquals(1, shadowOf(app.getSystemService(AlarmManager::class.java)).scheduledAlarms.size)
  }

  // ----- asking ---------------------------------------------------------------------------------

  @Test
  fun `Android's own page gets the file, and only to read it`() {
    Updates.fetch(app, version())
    assertTrue(Updates.ask(app, version()))
    val page = shadowOf(app).nextStartedActivity
    assertEquals(Intent.ACTION_VIEW, page.action)
    assertEquals("application/vnd.android.package-archive", page.type)
    assertEquals("content://${app.packageName}.deepwork.update/update/DeepWork-9.apk", page.data.toString())
    assertEquals(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK, page.flags)
  }

  // ----- by itself ------------------------------------------------------------------------------

  @Test
  @Config(sdk = [30])
  fun `before Android 12 it always asks`() {
    mayInstall(true)
    assertNull(Updates.allowed(app))
    assertFalse(Updates.whenIdle(app, version()))
    assertFalse(Updates.comeByItself(app, version()))
    assertEquals(0, sessions.size)
    assertEquals(emptyList<Int>(), server.asked)
  }

  @Test
  @Config(sdk = [34])
  fun `it comes by itself only where you allowed it, on Wi-Fi while the phone lies still`() {
    mayInstall(false)
    assertFalse(Updates.whenIdle(app, version()))
    assertEquals(0, jobs.allPendingJobs.size)

    mayInstall(true)
    assertTrue(Updates.whenIdle(app, version()))
    val job = jobs.allPendingJobs.single()
    assertEquals(JobInfo.NETWORK_TYPE_UNMETERED, job.networkType)
    assertTrue(job.isRequireDeviceIdle && job.isRequireBatteryNotLow && job.isPersisted)
    // asked again it stays as it is: a new one would start waiting from the beginning
    assertTrue(Updates.whenIdle(app, version()))
    assertSame(job, jobs.allPendingJobs.single())
    // a newer one takes its place
    assertTrue(Updates.whenIdle(app, version(10)))
    assertEquals(10L, jobs.allPendingJobs.single().extras.getLong("code"))
    // no longer allowed, or already there
    assertFalse(Updates.whenIdle(app, version(0)))
    assertEquals(0, jobs.allPendingJobs.size)
  }

  @Test
  @Config(sdk = [34])
  fun `by itself it is fetched and handed to Android without a question`() {
    mayInstall(true)
    assertFalse(Updates.comeByItself(app, version()))
    assertEquals(1, sessions.size)
    assertEquals(app.packageName, sessions.single().appPackageName)
  }

  @Test
  @Config(sdk = [34])
  fun `without internet it tries again later, a damaged file is not fetched over and over`() {
    mayInstall(true)
    assertTrue(Updates.comeByItself(app, version { put("url", "http://localhost:1/DeepWork.apk") }))
    assertFalse(Updates.comeByItself(app, version { put("sha256", "00".repeat(32)) }))
    assertEquals(0, sessions.size)
  }

  @Test
  @Config(sdk = [34])
  fun `it waits while a session runs or something is due soon`() {
    mayInstall(true)
    due(25)
    assertTrue(Updates.comeByItself(app, version()))
    due(300, group = "b1@run")
    assertTrue(Updates.comeByItself(app, version()))
    due(300, group = "b1@break")
    assertTrue(Updates.comeByItself(app, version()))
    assertEquals(0, sessions.size)
    // the file is there, so it is quick once there is a quiet moment
    due(300)
    assertFalse(Updates.comeByItself(app, version()))
    assertEquals(1, sessions.size)
    assertEquals(listOf(0), server.asked)
  }

  @Test
  @Config(sdk = [34])
  fun `a phone that wants to ask after all is left alone`() {
    mayInstall(true)
    Updates.comeByItself(app, version())
    val session = sessions.single().sessionId
    UpdateReceiver().onReceive(
      app,
      Intent()
        .putExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_PENDING_USER_ACTION)
        .putExtra(PackageInstaller.EXTRA_SESSION_ID, session),
    )
    assertEquals(0, sessions.size)
    assertNull(shadowOf(app).nextStartedActivity)
  }
}
