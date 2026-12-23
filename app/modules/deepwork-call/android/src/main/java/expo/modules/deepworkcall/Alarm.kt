package expo.modules.deepworkcall

import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.TimeUnit
import kotlin.math.max
import kotlin.math.roundToLong

internal const val TAG = "DeepWork"
internal const val MINUTE = 60_000L

/** The time, which the tests set by hand. */
internal object Clock {
  var now: () -> Long = System::currentTimeMillis
}

/** When one step fails, the next ones still happen and the app stays open. */
internal inline fun safely(what: String, step: () -> Unit) {
  try {
    step()
  } catch (e: Exception) {
    Log.e(TAG, "$what failed", e)
  }
}

internal fun JSONObject.text(name: String): String = if (isNull(name)) "" else optString(name)

internal fun JSONArray?.objects(): List<JSONObject> =
  if (this == null) emptyList() else (0 until length()).mapNotNull { optJSONObject(it) }

/** A button on a reminder. With a `url` it opens the app there, otherwise it is handled without the app. */
internal class Button(json: JSONObject) {
  val id = json.text("id")
  val label = json.text("label")
  val url = json.text("url")
}

/**
 * One thing the phone does at a set time: show a reminder, ring like a call, or sync quietly.
 * The app plans them (src/lib/plan.ts) with every word that will be on screen; this side only
 * carries them out, so it works with the app closed and without internet. Fields it does not
 * know are kept and handed back to the call screen.
 */
internal class Alarm(val json: JSONObject) {
  val id = json.text("id")

  /** What it is about (lead, start, missed, call…), for the history and the call screen. */
  val kind = json.text("kind")
  val mode = json.text("mode").ifEmpty { NOTIFY }
  val at = json.optLong("at")

  /** Later than this it is of no use any more. */
  val until = json.optLong("until", at + 60 * MINUTE)

  /** The moment `{in}` in the texts counts down to. */
  val startsAt = json.optLong("starts_at")
  val url = json.text("url").ifEmpty { "deepwork://today" }

  /** Alarms about the same thing at the same time. Answering one answers them all. */
  val group = json.text("group")
  val blockId = json.text("block_id")

  /** Set as an alarm clock, which Android never holds back to save battery. */
  val strong = json.optBoolean("strong")

  /** Stays silent when something of its group was already answered. */
  val unlessAnswered = json.optBoolean("unless_answered")

  /** Only stands by: stays silent when a call of its group has already rung. */
  val unlessCalled = json.optBoolean("unless_called")

  /** Morning note, evening review…: a note without the urgency of a reminder. */
  val quiet = json.optBoolean("quiet")

  /** This call was not answered before. */
  val second = json.optBoolean("second")
  val buttons = json.optJSONArray("buttons").objects().map(::Button).filter { it.id.isNotEmpty() }.take(3)

  fun title(now: Long, words: Words) = fill(text("title", now).ifEmpty { "DeepWork" }, now, words)

  fun body(now: Long, words: Words) = fill(text("body", now), now, words)

  /** Put off or called again, it can come after the start: `title_now` and `body_now` are for then. */
  private fun text(name: String, now: Long): String =
    (if (startsAt in 1..now) json.text("${name}_now") else "").ifEmpty { json.text(name) }

  /** `{in}` is worked out when the text is shown, so a late or repeated reminder is still right. */
  private fun fill(text: String, now: Long, words: Words): String {
    if (startsAt <= 0 || !text.contains("{in}")) return text
    return text.replace("{in}", words.length(max(1, ((startsAt - now) / MINUTE.toDouble()).roundToLong())))
  }

  /** The same thing once more, at another time. It no longer stands by: it was asked for, or is still owed. */
  fun again(at: Long, tag: String, change: JSONObject.() -> Unit = {}): Alarm {
    val next = JSONObject(json.toString())
    next.remove("unless_called")
    next.put("id", "${id.substringBefore('#')}#$tag${at / MINUTE}")
    next.put("at", at)
    next.put("until", max(until, at + 10 * MINUTE))
    next.change()
    return Alarm(next)
  }

  companion object {
    const val NOTIFY = "notify"
    const val CALL = "call"
    const val SILENT = "silent"

    fun parse(text: String): Alarm = Alarm(JSONObject(text))
  }
}

/** The app's words for this side, in the app's language (English until the app has sent them). */
internal class Words(settings: JSONObject) {
  private val words = settings.optJSONObject("words") ?: JSONObject()

  operator fun get(name: String): String = words.text(name).ifEmpty { ENGLISH[name] ?: "" }

  /** "45 min", "1 h 30 min", "2 h". */
  fun length(minutes: Long): String {
    val h = TimeUnit.MINUTES.toHours(minutes)
    val m = minutes - TimeUnit.HOURS.toMinutes(h)
    return listOfNotNull(
      if (h > 0) "$h ${this[if (h == 1L) "h1" else "h"]}" else null,
      if (m > 0 || h == 0L) "$m ${this["min"]}" else null,
    ).joinToString(" ")
  }

  private companion object {
    val ENGLISH = mapOf(
      "h" to "h",
      "h1" to "h",
      "min" to "min",
      "calling" to "DeepWork is calling",
      "answer" to "Answer",
      "decline" to "Decline",
      "later" to "Remind me in 10 min",
      "connecting" to "Connecting…",
      "hang_up" to "Hang up",
      "missed" to "Missed call from DeepWork",
      "missed_again" to "I'll call again in 5 minutes.",
      "busy" to "You were on another call.",
      "call_back" to "Call back",
      "ok" to "OK",
      "snoozed" to "Moved to {time}",
      "reminding" to "I'll remind you again at {time}",
      "skipped" to "Skipped",
      "done" to "Marked as done",
      "extended" to "10 more minutes, until {time}",
      "finish" to "Finish",
      "extend" to "+10 min",
    )
  }
}
