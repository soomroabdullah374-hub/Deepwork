package expo.modules.deepworkcall

import android.animation.ValueAnimator
import android.content.Context
import android.content.res.ColorStateList
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.os.Build
import android.text.TextUtils
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.animation.LinearInterpolator
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.Space
import android.widget.TextView
import kotlin.math.min

/** Who is calling and why, with Decline, Answer and "Remind me in 10 min". */
internal class RingingView(
  context: Context,
  title: String,
  body: String,
  private val words: Words,
  onAnswer: () -> Unit,
  onDecline: () -> Unit,
  onLater: () -> Unit,
  private val onHangUp: () -> Unit,
) : LinearLayout(context) {
  private val status = text(words["calling"], BRAND, 16f)
  private val buttons = FrameLayout(context)
  private val pulse = Pulse(context)

  init {
    orientation = VERTICAL
    gravity = Gravity.CENTER_HORIZONTAL
    setBackgroundColor(BACKGROUND)
    isClickable = true
    setPadding(px(24), px(72), px(24), px(56))
    addView(pulse, LayoutParams(px(200), px(200)))
    addView(status, wide().apply { topMargin = px(12) })
    addView(
      text(title, TEXT, 30f).apply {
        typeface = Typeface.SERIF
        maxLines = 3
        ellipsize = TextUtils.TruncateAt.END
      },
      wide().apply { topMargin = px(10) },
    )
    addView(
      text(body, MUTED, 17f).apply {
        maxLines = 5
        ellipsize = TextUtils.TruncateAt.END
        setLineSpacing(0f, 1.25f)
      },
      wide().apply { topMargin = px(10) },
    )
    addView(Space(context), LayoutParams(0, 0, 1f))
    buttons.addView(ringing(onAnswer, onDecline, onLater))
    addView(buttons, wide())
  }

  /** Answered: waiting for the conversation to come up. */
  fun connecting() {
    status.text = words["connecting"]
    buttons.removeAllViews()
    buttons.addView(row(round(words["hang_up"], RED, hangUp = true, onHangUp)))
  }

  private fun ringing(onAnswer: () -> Unit, onDecline: () -> Unit, onLater: () -> Unit) = LinearLayout(context).apply {
    orientation = VERTICAL
    gravity = Gravity.CENTER_HORIZONTAL
    addView(
      text(words["later"], TEXT, 16f).apply {
        setPadding(px(22), px(13), px(22), px(13))
        background = pressable(GradientDrawable().apply {
          cornerRadius = px(28).toFloat()
          setColor(RAISED)
        })
        setOnClickListener { onLater() }
      },
      LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { bottomMargin = px(36) },
    )
    addView(
      row(
        round(words["decline"], RED, hangUp = true, onDecline),
        round(words["answer"], GREEN, hangUp = false, onAnswer),
      ),
      wide(),
    )
  }

  private fun row(vararg views: View) = LinearLayout(context).apply {
    orientation = HORIZONTAL
    gravity = Gravity.CENTER
    views.forEach { addView(it, LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)) }
  }

  private fun round(label: String, color: Int, hangUp: Boolean, onClick: () -> Unit): View = LinearLayout(context).apply {
    orientation = VERTICAL
    gravity = Gravity.CENTER_HORIZONTAL
    addView(
      ImageView(context).apply {
        setImageResource(R.drawable.deepwork_phone)
        rotation = if (hangUp) 135f else 0f
        scaleType = ImageView.ScaleType.CENTER
        background = pressable(GradientDrawable().apply {
          shape = GradientDrawable.OVAL
          setColor(color)
        })
        contentDescription = label
        setOnClickListener { onClick() }
      },
      LayoutParams(px(78), px(78)),
    )
    addView(
      text(label, TEXT, 15f).apply { importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO },
      wide().apply { topMargin = px(12) },
    )
  }

  private fun pressable(shape: GradientDrawable) = RippleDrawable(ColorStateList.valueOf(0x33FFFFFF), shape, null)

  private fun text(value: String, color: Int, size: Float) = TextView(context).apply {
    text = value
    setTextColor(color)
    textSize = size
    gravity = Gravity.CENTER
  }

  private fun wide() = LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)

  private fun px(dp: Int) = (dp * resources.displayMetrics.density).toInt()

  /** The DeepWork mark with circles going out from it. */
  private class Pulse(context: Context) : FrameLayout(context) {
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = BRAND }
    private var at = 0.35f
    private val animator = ValueAnimator.ofFloat(0f, 1f).apply {
      duration = 2400
      repeatCount = ValueAnimator.INFINITE
      interpolator = LinearInterpolator()
      addUpdateListener {
        at = it.animatedValue as Float
        invalidate()
      }
    }

    init {
      setWillNotDraw(false)
      val density = resources.displayMetrics.density
      addView(
        ImageView(context).apply {
          setImageResource(R.drawable.deepwork_mark)
          imageTintList = ColorStateList.valueOf(BRAND)
        },
        LayoutParams((76 * density).toInt(), (76 * density).toInt(), Gravity.CENTER),
      )
    }

    override fun onDraw(canvas: Canvas) {
      val full = min(width, height) / 2f
      for (step in listOf(at, (at + 0.5f) % 1f)) {
        paint.alpha = (46 * (1 - step)).toInt()
        canvas.drawCircle(width / 2f, height / 2f, full * (0.42f + 0.58f * step), paint)
      }
    }

    override fun onAttachedToWindow() {
      super.onAttachedToWindow()
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O || ValueAnimator.areAnimatorsEnabled()) animator.start()
    }

    override fun onDetachedFromWindow() {
      animator.cancel()
      super.onDetachedFromWindow()
    }
  }

  companion object {
    const val BACKGROUND = 0xFF141413.toInt()
    private const val RAISED = 0xFF30302E.toInt()
    private const val TEXT = 0xFFFAF9F5.toInt()
    private const val MUTED = 0xFFB0AEA5.toInt()
    private const val BRAND = 0xFFD97757.toInt()
    private const val RED = 0xFFC4453C.toInt()
    private const val GREEN = 0xFF3E8E5B.toInt()
  }
}
