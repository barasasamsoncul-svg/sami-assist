package expo.modules.samivoip

import android.app.Activity
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Bundle
import android.view.Gravity
import android.view.WindowManager
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView

class SaMiIncomingCallActivity : Activity() {
  private var callPayload: Map<String, String> = emptyMap()

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    allowDisplayOverLockScreen()
    callPayload = SaMiCallNotificationManager.payloadFromIntent(intent)
    render()
  }

  override fun onNewIntent(intent: android.content.Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    callPayload = SaMiCallNotificationManager.payloadFromIntent(intent)
    render()
  }

  private fun allowDisplayOverLockScreen() {
    window.addFlags(
      WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or
        WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON or
        WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
    )
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
      setShowWhenLocked(true)
      setTurnScreenOn(true)
    }
  }

  private fun render() {
    val callerName = callPayload[SaMiCallNotificationManager.EXTRA_CALLER_NAME]
      ?.takeIf { it.isNotBlank() } ?: "SaMi contact"

    val root = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER
      setPadding(28, 42, 28, 42)
      setBackgroundColor(Color.rgb(0, 5, 53))
    }
    val heading = TextView(this).apply {
      text = "INCOMING VOICE CALL"
      textSize = 13f
      letterSpacing = 0.12f
      setTextColor(Color.rgb(190, 205, 255))
      gravity = Gravity.CENTER
    }
    val name = TextView(this).apply {
      text = callerName
      textSize = 30f
      typeface = Typeface.create("sans-serif", Typeface.BOLD)
      setTextColor(Color.WHITE)
      gravity = Gravity.CENTER
      setPadding(0, 30, 0, 12)
    }
    val description = TextView(this).apply {
      text = "SaMi voice call"
      textSize = 16f
      setTextColor(Color.rgb(205, 215, 245))
      gravity = Gravity.CENTER
      setPadding(0, 0, 0, 56)
    }
    val answer = Button(this).apply {
      text = "Answer"
      textSize = 17f
      isAllCaps = false
      setTextColor(Color.WHITE)
      background = rounded(Color.rgb(24, 150, 87))
      setOnClickListener {
        SaMiCallNotificationManager.handleAction(this@SaMiIncomingCallActivity, "answer", callPayload)
        finish()
      }
    }
    val decline = Button(this).apply {
      text = "Decline"
      textSize = 17f
      isAllCaps = false
      setTextColor(Color.WHITE)
      background = rounded(Color.rgb(190, 48, 59))
      setOnClickListener {
        SaMiCallNotificationManager.handleAction(this@SaMiIncomingCallActivity, "reject", callPayload)
        finish()
      }
    }

    root.addView(heading, LinearLayout.LayoutParams(-1, -2))
    root.addView(name, LinearLayout.LayoutParams(-1, -2))
    root.addView(description, LinearLayout.LayoutParams(-1, -2))
    root.addView(answer, LinearLayout.LayoutParams(-1, 58).apply { bottomMargin = 14 })
    root.addView(decline, LinearLayout.LayoutParams(-1, 58))
    setContentView(root)
  }

  private fun rounded(color: Int) = GradientDrawable().apply {
    setColor(color)
    cornerRadius = 24f
  }
}