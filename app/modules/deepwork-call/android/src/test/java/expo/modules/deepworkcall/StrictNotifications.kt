package expo.modules.deepworkcall

import android.app.NotificationChannel
import android.app.NotificationManager
import org.robolectric.annotation.Implementation
import org.robolectric.annotation.Implements
import org.robolectric.shadows.ShadowNotificationManager

/** What a real phone refuses and Robolectric's own stand-in lets through. */
@Implements(NotificationManager::class)
class StrictNotifications : ShadowNotificationManager() {
  @Implementation(minSdk = 26)
  public override fun createNotificationChannel(channel: NotificationChannel) {
    check(!broken) { "this phone does not answer" }
    super.createNotificationChannel(channel)
  }

  @Implementation(minSdk = 26)
  public override fun deleteNotificationChannel(channelId: String) {
    require(channelId != NotificationChannel.DEFAULT_CHANNEL_ID) { "Cannot delete default channel" }
    super.deleteNotificationChannel(channelId)
  }

  companion object {
    /** Any other trouble a phone may make. */
    var broken = false
  }
}
