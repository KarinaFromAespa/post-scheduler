package com.postscheduler

import android.app.Application
import coil.ImageLoader
import coil.ImageLoaderFactory
import coil.decode.VideoFrameDecoder
import com.facebook.FacebookSdk

/**
 * Facebook Login needs a real App ID + client token from the Facebook
 * Developer App before the SDK can start at all — with placeholders it
 * throws at launch and the app never opens. So init is skipped entirely
 * until both are real (gradle properties planner.facebook.app.id and
 * planner.facebook.client.token). Until then the app works normally
 * without Facebook, and the Connect Page screen says what is missing
 * instead of crashing.
 *
 * Also supplies the image loader: VideoFrameDecoder lets Coil pull a
 * frame out of a video URL, so a video story or reel shows a thumbnail
 * instead of a blank tile.
 */
class PlannerApp : Application(), ImageLoaderFactory {
    override fun onCreate() {
        super.onCreate()
        val appId = getString(R.string.facebook_app_id)
        val clientToken = getString(R.string.facebook_client_token)
        if (appId != "0" && clientToken.isNotBlank() && clientToken != "0") {
            // The SDK silently defaults to the oldest usable Graph API
            // version when none is set — v16.0, which Meta removed in
            // May 2025 — so the app's Graph calls ran on Meta's silent
            // auto-upgrade. Pin the version before initializing.
            FacebookSdk.setGraphApiVersion("v27.0")
            FacebookSdk.sdkInitialize(this)
        }
    }

    override fun newImageLoader(): ImageLoader {
        return ImageLoader.Builder(this)
            .components { add(VideoFrameDecoder.Factory()) }
            .build()
    }
}
