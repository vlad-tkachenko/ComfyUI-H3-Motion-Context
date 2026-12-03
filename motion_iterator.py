"""H3 Motion Clip Iterator: pick a shot's prompt and reference pictures.

A Clip node describes one clip: a prompt, a duration, up to nine optional
pictures, three video frames, three video-audio and three audio inputs.
Any number of Clips can be wired into an Iterator's ``clip_0``, ``clip_1``
... inputs; the Iterator takes a ``clip_index`` and hands back the prompt
and media for that clip.

The Iterator's outputs go straight into MiniMax H3 Reference to Video:

    H3 Motion Clip (shot 0) --\
    H3 Motion Clip (shot 1) ---> H3 Motion Clip Iterator
    H3 Motion Clip (shot 2) --/
        outputs: clips, duration, prompt, image_0 .., video_0 ..,
                 video_audio_0 .., audio_0 ..


``clip_index`` selects ``clip_<clip_index>`` by name, so a graph can
use Load Latent's clip_index (0 for the first clip) or H3 Chain Prompt's
clip_index (1 for the first clip) by numbering the Clip inputs the
same way.
"""

from comfy_api.latest import io

MotionClip = io.Custom("H3_MOTION_CLIP")
MAX_IMAGES = 9
MAX_AUDIO = 3
MAX_VIDEO = 3
MAX_VIDEO_AUDIO = 3


def _media_outputs(kind, prefix, noun, count):
    return [kind.Output(
        display_name="%s_%d" % (prefix, i),
        tooltip="Reference %s %d for this shot. Nothing when the shot has "
                "no %s there." % (noun, i + 1, noun))
        for i in range(count)]


def _media_span(entries, key):
    # Clip slots are numbered from 1, so the highest index is also the
    # number of Iterator outputs that group needs.
    needed = 0
    for shot_entry in entries.values():
        items = shot_entry.get(key) or {}
        indices = [int(name.rsplit("_", 1)[1]) for name in items
                   if "_" in name and name.rsplit("_", 1)[1].isdigit()]
        if indices:
            needed = max(needed, max(indices))
    return needed


def _connected_output_slots(prompt, node_id):
    if not prompt:
        return None
    node_id = str(node_id)
    slots = set()
    for node in prompt.values():
        for value in (node.get("inputs") or {}).values():
            if isinstance(value, list) and len(value) >= 2 \
                    and str(value[0]) == node_id:
                try:
                    slots.add(int(value[1]))
                except (TypeError, ValueError):
                    pass
    return slots


class MiniMaxH3MotionClip(io.ComfyNode):
    @classmethod
    def define_schema(cls):
        return io.Schema(
            node_id="MiniMaxH3MotionClip",
            display_name="H3 Motion Clip",
            category="conditioning/minimax",
            description="One shot for H3 Motion Clip Iterator: a prompt, a "
                        "duration, up to 9 reference pictures, and up to 3 "
                        "video, video-audio and audio inputs each.",
            inputs=[
                io.Float.Input("duration", default=5.0, min=0.0, max=3600.0,
                               step=0.1,
                               tooltip="Planned length of this shot in seconds. "
                                       "Carried with the shot; not sent to the "
                                       "model by itself."),
                io.String.Input("prompt", multiline=True, default="",
                                tooltip="What happens in this shot. <Picture n>, "
                                        "<Audio n> and <Video n> refer to "
                                        "picture_<n>, audio_<n> and "
                                        "video_<n>, in order."),
                io.Autogrow.Input(
                    "images", optional=True,
                    tooltip="Reference pictures for this shot, up to 9. Leave "
                            "a slot unconnected to use no picture there.",
                    template=io.Autogrow.TemplateNames(
                        input=io.Image.Input("picture"),
                        names=["picture_%d" % i
                               for i in range(1, MAX_IMAGES + 1)],
                        min=0),
                ),
                io.Autogrow.Input(
                    "videos", optional=True,
                    tooltip="Reference video frames for this shot, up to 3. "
                            "Leave a slot unconnected to use no video there.",
                    template=io.Autogrow.TemplateNames(
                        input=io.Image.Input("video"),
                        names=["video_%d" % i
                               for i in range(1, MAX_VIDEO + 1)],
                        min=0),
                ),
                io.Autogrow.Input(
                    "video_audios", optional=True,
                    tooltip="Soundtrack of the same-numbered reference video, "
                            "up to 3. Leave a slot unconnected when that "
                            "video has no sound.",
                    template=io.Autogrow.TemplateNames(
                        input=io.Audio.Input("video_audio"),
                        names=["video_audio_%d" % i
                               for i in range(1, MAX_VIDEO_AUDIO + 1)],
                        min=0),
                ),
                io.Autogrow.Input(
                    "audios", optional=True,
                    tooltip="Reference audio for this shot, up to 3. Leave a "
                            "slot unconnected to use no audio there.",
                    template=io.Autogrow.TemplateNames(
                        input=io.Audio.Input("audio"),
                        names=["audio_%d" % i
                               for i in range(1, MAX_AUDIO + 1)],
                        min=0),
                ),
            ],
            outputs=[
                MotionClip.Output(display_name="clip"),
            ],
        )

    @classmethod
    def execute(cls, duration, prompt, images=None, videos=None,
                video_audios=None, audios=None) -> io.NodeOutput:
        # duration rides with the shot for a later clip-length step.
        return io.NodeOutput({
            "duration": float(duration),
            "prompt": (prompt or "").rstrip(),
            "images": images or {},
            "videos": videos or {},
            "video_audios": video_audios or {},
            "audios": audios or {},
        })


class MiniMaxH3MotionIterator(io.ComfyNode):
    @classmethod
    def define_schema(cls):
        return io.Schema(
            node_id="MiniMaxH3MotionIterator",
            display_name="H3 Motion Clip Iterator",
            category="conditioning/minimax",
            description="Picks the prompt and reference media for one clip "
                        "from a list of H3 Motion Clip nodes.",
            inputs=[
                io.Int.Input("clip_index", min=0, max=9999,
                             step=1, force_input=True,
                             tooltip="Selects clip_<clip_index>. Wire Load "
                                     "Latent's clip_index (0 for the first "
                                     "clip) or H3 Chain Prompt's clip_index (1 "
                                     "for the first clip) and number the "
                                     "Clip inputs to match."),
                io.Autogrow.Input(
                    "clips", optional=True,
                    template=io.Autogrow.TemplatePrefix(
                        input=MotionClip.Input("clip"),
                        prefix="clip_", min=0, max=100),
                ),
            ],
            hidden=[io.Hidden.prompt, io.Hidden.unique_id],
            outputs=[
                io.Int.Output(
                    display_name="clips",
                    tooltip="How many clip_<n> inputs are connected. Wire it "
                            "into H3 Motion Context Chain's clips field."),
                io.Float.Output(
                    display_name="duration",
                    tooltip="This shot's planned length in seconds, from its "
                            "H3 Motion Clip."),
                io.String.Output(display_name="prompt"),
                *_media_outputs(io.Image, "image", "picture", MAX_IMAGES),
                *_media_outputs(io.Image, "video", "video", MAX_VIDEO),
                *_media_outputs(io.Audio, "video_audio", "video audio",
                                MAX_VIDEO_AUDIO),
                *_media_outputs(io.Audio, "audio", "audio", MAX_AUDIO),
            ],
        )

    @classmethod
    def execute(cls, clip_index, clips=None) -> io.NodeOutput:
        index = int(clip_index)
        name = "clip_%d" % index
        entries = clips or {}
        shot = entries.get(name)
        if shot is None:
            available = ", ".join(sorted(entries)) or "none"
            raise ValueError(
                "h3_motion_context: %s is not connected to H3 Motion "
                "Iterator (connected: %s). Wire that H3 Motion Clip "
                "node, or change clip_index." % (name, available))

        hidden = cls.hidden
        slots = _connected_output_slots(
            hidden.prompt, hidden.unique_id) if hidden else None
        # clips, duration and prompt come before the media outputs.
        image_start = 3
        image_end = image_start + MAX_IMAGES
        video_end = image_end + MAX_VIDEO
        video_audio_start = video_end
        video_audio_end = video_audio_start + MAX_VIDEO_AUDIO
        audio_end = video_audio_end + MAX_AUDIO
        counts = None if slots is None else {
            "images": sum(1 for slot in slots
                          if image_start <= slot < image_end),
            "videos": sum(1 for slot in slots
                          if image_end <= slot < video_end),
            "video_audios": sum(1 for slot in slots
                                if video_audio_start <= slot < video_audio_end),
            "audios": sum(1 for slot in slots
                          if video_audio_end <= slot < audio_end),
        }
        for key, clip_prefix, out_prefix, noun in (
                ("images", "picture", "image", "picture"),
                ("videos", "video", "video", "video"),
                ("video_audios", "video_audio", "video_audio", "video audio"),
                ("audios", "audio", "audio", "audio")):
            if counts is None:
                break
            needed = _media_span(entries, key)
            count = counts[key]
            if needed > count:
                hint = "Connect %s_%d on the Iterator" % (out_prefix, count)
                raise ValueError(
                    "h3_motion_context: a H3 Motion Clip has %s inputs "
                    "connected up to %s_%d, but H3 Motion Clip Iterator "
                    "has %d %s output(s) connected. %s, or disconnect the "
                    "extra Clip %s input(s)."
                    % (noun, clip_prefix, needed, count, noun, hint, noun))

        images = shot.get("images") or {}
        audios = shot.get("audios") or {}
        videos = shot.get("videos") or {}
        video_audios = shot.get("video_audios") or {}
        return io.NodeOutput(
            len(entries), float(shot.get("duration") or 0.0), shot["prompt"],
            *(images.get("picture_%d" % (i + 1))
              for i in range(MAX_IMAGES)),
            *(videos.get("video_%d" % (i + 1))
              for i in range(MAX_VIDEO)),
            *(video_audios.get("video_audio_%d" % (i + 1))
              for i in range(MAX_VIDEO_AUDIO)),
            *(audios.get("audio_%d" % (i + 1))
              for i in range(MAX_AUDIO)))


NODE_CLASS_MAPPINGS = {
    "MiniMaxH3MotionClip": MiniMaxH3MotionClip,
    "MiniMaxH3MotionIterator": MiniMaxH3MotionIterator,
}
NODE_DISPLAY_NAME_MAPPINGS = {
    "MiniMaxH3MotionClip": "H3 Motion Clip",
    "MiniMaxH3MotionIterator": "H3 Motion Clip Iterator",
}
