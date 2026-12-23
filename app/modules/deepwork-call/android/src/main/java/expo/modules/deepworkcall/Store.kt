package expo.modules.deepworkcall

import android.content.Context
import android.content.SharedPreferences
import android.util.Log
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject
import java.util.UUID

/** Tells the app, when it is open, that something happened on this side. */
internal object Bridge {
  @Volatile
  var listener: ((String) -> Unit)? = null

  fun tell(what: String) {
    listener?.invoke(what)
  }
}

/**
 * What has to survive the app being closed and the phone restarting: the plan, what already
 * went off, what was answered, what was pressed while the app was closed, and a record of
 * every reminder and call.
 */
internal object Store {
  private const val FILE = "deepwork.phone"
  private const val PLAN = "plan"
  private const val EXTRAS = "extras"
  private const val SETTINGS = "settings"
  private const val ARMED = "armed"
  private const val FIRED = "fired"
  private const val ANSWERED = "answered"
  private const val CALLED = "called"
  private const val FINISHED = "finished"
  private const val LOG = "log"
  private const val QUEUE = "queue"
  private const val KEEP_LOG = 200
  /** How long an alarm may still be on its way. */
  private const val DUE = 2 * MINUTE

  // longer than the plan reaches (14 days), so nothing in it is forgotten
  private const val KEEP = 16 * 24 * 60 * MINUTE

  private var cache: List<Alarm>? = null

  private fun prefs(context: Context): SharedPreferences =
    context.applicationContext.getSharedPreferences(FILE, Context.MODE_PRIVATE)

  private fun array(context: Context, key: String): JSONArray = try {
    JSONArray(prefs(context).getString(key, null) ?: "[]")
  } catch (_: JSONException) {
    JSONArray()
  }

  private fun map(context: Context, key: String): JSONObject = try {
    JSONObject(prefs(context).getString(key, null) ?: "{}")
  } catch (_: JSONException) {
    JSONObject()
  }

  // commit, not apply: the process may be stopped right after an alarm
  private fun save(context: Context, vararg values: Pair<String, Any>) {
    val editor = prefs(context).edit()
    values.forEach { (key, value) -> editor.putString(key, value.toString()) }
    editor.commit()
  }

  // ----- the plan -----------------------------------------------------------------------

  /**
   * The app's new plan. `groups` are the sessions that still count: reminders this side added
   * for anything else (a repeat, a second ring) go. An alarm that is due this very moment stays,
   * because the new plan only holds what is still to come. What you are done with stays away,
   * though the app may not know yet.
   */
  @Synchronized
  fun setPlan(context: Context, alarms: JSONArray, settings: JSONObject, groups: Set<String>) {
    val now = Clock.now()
    val finished = map(context, FINISHED)
    val next = alarms.objects().filter { !finished.has(it.text("group")) }
    val seen = next.map { it.text("id") }.toSet() + fired(context)
    fun counts(alarm: Alarm) = alarm.group.isEmpty() || alarm.group in groups
    val due = array(context, PLAN).objects().map(::Alarm)
      .filter { it.at in now - DUE..now && it.id !in seen && counts(it) }
    val extras = array(context, EXTRAS).objects().map(::Alarm)
      .filter { it.until > now && counts(it) }
    save(context, PLAN to JSONArray(next), SETTINGS to settings, EXTRAS to JSONArray((extras + due).distinctBy { it.id }.map { it.json }))
    cache = null
  }

  /** Everything waiting or recent, in time order; at the same moment the call comes first. */
  @Synchronized
  fun plan(context: Context): List<Alarm> = cache ?: (array(context, PLAN).objects() + array(context, EXTRAS).objects())
    .map(::Alarm)
    .filter { it.id.isNotEmpty() }
    .distinctBy { it.id }
    .sortedWith(compareBy({ it.at }, { it.mode != Alarm.CALL }))
    .also { cache = it }

  fun find(context: Context, id: String): Alarm? = plan(context).firstOrNull { it.id == id }

  @Synchronized
  fun add(context: Context, alarm: Alarm) {
    val now = Clock.now()
    val rest = array(context, EXTRAS).objects().filter { Alarm(it).id != alarm.id && Alarm(it).until > now }
    save(context, EXTRAS to JSONArray(rest + alarm.json))
    cache = null
  }

  /** Nothing more about this session (skipped, done, moved). */
  @Synchronized
  fun dropGroup(context: Context, group: String) {
    if (group.isEmpty()) return
    fun without(key: String) = JSONArray(array(context, key).objects().filter { it.text("group") != group })
    save(context, PLAN to without(PLAN), EXTRAS to without(EXTRAS))
    cache = null
  }

  fun settings(context: Context): JSONObject = map(context, SETTINGS)

  fun words(context: Context) = Words(settings(context))

  // ----- alarms set with Android (id → time) ------------------------------------------------

  fun armed(context: Context): Map<String, Long> = map(context, ARMED).let { m -> m.keys().asSequence().associateWith { m.optLong(it) } }

  fun setArmed(context: Context, armed: Map<String, Long>) = save(context, ARMED to JSONObject(armed))

  // ----- once only --------------------------------------------------------------------------

  /** True the first time: an alarm that went off never goes off twice. */
  @Synchronized
  fun claim(context: Context, id: String): Boolean = remember(context, FIRED, id)

  /** The ids of everything that went off lately. */
  fun fired(context: Context): Set<String> = map(context, FIRED).keys().asSequence().toSet()

  /** Seen, or answered. */
  @Synchronized
  fun answer(context: Context, group: String) {
    if (group.isNotEmpty()) remember(context, ANSWERED, group)
  }

  fun answered(context: Context, group: String): Boolean = group.isNotEmpty() && map(context, ANSWERED).has(group)

  /** A call about it has rung. */
  @Synchronized
  fun call(context: Context, group: String) {
    if (group.isNotEmpty()) remember(context, CALLED, group)
  }

  fun called(context: Context, group: String): Boolean = group.isNotEmpty() && map(context, CALLED).has(group)

  /** Done with it: nothing more comes, whatever the app plans. */
  @Synchronized
  fun finish(context: Context, group: String) {
    if (group.isNotEmpty()) remember(context, FINISHED, group)
    dropGroup(context, group)
  }

  private fun remember(context: Context, key: String, name: String): Boolean {
    val seen = map(context, key)
    if (seen.has(name)) return false
    val now = Clock.now()
    seen.keys().asSequence().toList().filter { seen.optLong(it) < now - KEEP }.forEach { seen.remove(it) }
    save(context, key to seen.put(name, now))
    return true
  }

  // ----- the record of what happened ----------------------------------------------------------

  /** `what`: shown, rang, answered, declined, missed, late, phone_off, blocked… */
  @Synchronized
  fun log(context: Context, alarm: Alarm, what: String, note: String = "") {
    val now = Clock.now()
    Log.i(TAG, "${alarm.kind} ${alarm.id}: $what $note")
    val entry = JSONObject()
      .put("id", alarm.id)
      .put("kind", alarm.kind)
      .put("mode", alarm.mode)
      .put("title", alarm.title(now, words(context)))
      .put("due", alarm.at)
      .put("when", now)
      .put("what", what)
    if (note.isNotEmpty()) entry.put("note", note)
    val entries = array(context, LOG).objects() + entry
    save(context, LOG to JSONArray(entries.takeLast(KEEP_LOG)))
    Bridge.tell("log")
  }

  fun history(context: Context): String = array(context, LOG).toString()

  // ----- buttons pressed while the app was closed ------------------------------------------------

  @Synchronized
  fun enqueue(context: Context, type: String, blockId: String, minutes: Int? = null) {
    if (blockId.isEmpty()) return
    val action = JSONObject()
      .put("id", UUID.randomUUID().toString())
      .put("type", type)
      .put("block_id", blockId)
      .put("at", Clock.now())
    if (minutes != null) action.put("minutes", minutes)
    save(context, QUEUE to array(context, QUEUE).put(action))
    Bridge.tell("queue")
  }

  fun queue(context: Context): String = array(context, QUEUE).toString()

  @Synchronized
  fun dequeue(context: Context, ids: Set<String>) {
    save(context, QUEUE to JSONArray(array(context, QUEUE).objects().filter { it.text("id") !in ids }))
  }

  @Synchronized
  fun clear(context: Context) {
    prefs(context).edit().clear().commit()
    cache = null
  }
}
