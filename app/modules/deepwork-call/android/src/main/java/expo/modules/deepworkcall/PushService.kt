package expo.modules.deepworkcall

import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage

/**
 * The server's second line: it sends the id of every alarm when it is due, in case this phone
 * held the alarm back. When it already went off, nothing happens.
 */
class PushService : FirebaseMessagingService() {
  override fun onMessageReceived(message: RemoteMessage) {
    if (message.data["deepwork"] != "alarm") return
    val alarm = message.data["alarm_id"]?.let { Store.find(this, it) } ?: return
    safely("the pushed alarm ${alarm.id}") { Alarms.goOff(this, alarm, "push") }
    safely("catching up") { Alarms.catchUp(this) }
    safely("setting the alarms") { Alarms.arm(this) }
  }

  override fun onNewToken(token: String) {
    // the app sends the new address to the server
    SyncService.start(this, "token")
  }
}
