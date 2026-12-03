"""H3 Chain Movie: join a finished chain into one movie.

EXPERIMENTAL

Reads the clips of a chain saved by H3 Motion Context Save Latent and
joins them into one movie, with the same picture and sound cuts H3 Chain
Upscale's movie uses:

    picture   drops the previous clip's overlapping tail and keeps this
              clip's head.
    sound     keeps the previous clip's tail, cuts this clip's head, and
              fades the two together over the first few hundredths of a
              second.

No model and no refine. At Upscale 1.0 every clip is decoded from its
latent, so the movie comes out at the chain's own resolution. Above 1.0
the latents are upscaled before they are decoded, with the same tiled
upscaler H3 Chain Upscale uses.

The pin length and the Geiru drop are read from the chain when Save
Latent recorded them; the node's settings are only the fallback for
chains saved without them.

Everything lands in output_folder, or output/h3_chain_movie/<chain
folder>/ when that is empty. A stopped run resumes decoding where it
stopped. A clip that changed, or the clip after it (whose head was
decoded with a lead-in from it), is decoded again.

The panel (web/h3_chain_movie.js) queues this node alone with its
Recreate movie button, and plays the joined movie with the same player
Chain Upscale has, join markers included. Its routes are registered by
register_movie_routes.
"""

import logging
import os
import shutil

import folder_paths

from . import tile_plan
from . import upscale_plan as plan
from .disk_upscale import upscale_list
from .refine_blend import pixel_frames, steps_for_frames
from .upscale_pass import (
    AUDIO_KBPS,
    CRF_DEFAULT,
    ENCODER_SPEEDS,
    GEIRU_DROP,
    _chain_paths,
    _chain_record,
    _encode_from,
    _movie_path,
    join_movie,
)
from .video_out import (
    PREVIEW_SUBDIR,
    grab_frame,
    gpu_encoders,
    make_preview,
    preview_name,
)

_LOG = logging.getLogger("h3_motion_context")

PREFIX = "h3_motion_context: chain movie"
ROOT = "h3_chain_movie"
SUFFIX = "_movie"
EVENT = "h3mc.movie"


def _report(unique_id, stage):
    _LOG.info("%s: %s", PREFIX, stage)
    try:
        from server import PromptServer
        PromptServer.instance.send_sync(EVENT, {
            "node": str(unique_id), "stage": stage})
    except Exception:
        pass


def _holds_upscale(root):
    """True when root already holds an H3 Chain Upscale's clip folders."""
    if not os.path.isdir(root):
        return False
    for name in os.listdir(root):
        if not plan.CLIP_DIR.match(name):
            continue
        if os.path.isfile(os.path.join(root, name, "manifest.json")):
            return True
    return False


def _drop_changed_frames(root, latents, upscale_key=None):
    """Forget decoded frames whose latent or upscale settings changed.

    A clip's frames come from its latent, scaled when Upscale is above
    1.0. The clip after it is decoded with a lead-in from those same
    latent steps, so its frames go too when this one changes. The record
    is written before decoding, so a stopped run resumes instead of
    starting over.
    """
    record_path = os.path.join(root, "frames.json")
    known = plan.read_json(record_path)
    changed = []
    for index, latent in enumerate(latents, start=1):
        stamp = plan.stamp(latent)
        if upscale_key:
            stamp = "%s|%s" % (stamp, upscale_key)
        if known.get(str(index)) != stamp:
            changed.append(index)
            known[str(index)] = stamp
    plan.write_json(record_path, known)
    for index in changed:
        # the changed clip, and the one whose lead-in used it
        for affected in (index, index + 1):
            if affected <= len(latents):
                shutil.rmtree(plan.frames_dir(root, affected), ignore_errors=True)


def _check_root(root):
    """Refuse a folder that already holds an upscale's frames."""
    if _holds_upscale(root):
        raise ValueError(
            "%s: %s already holds an H3 Chain Upscale. Pick another "
            "output_folder; the movie must not share the upscale's "
            "frames." % (PREFIX, root))


def _movie_file(chain_folder, output_folder=""):
    """(movie folder, movie file) for a chain, or an error when the movie
    has not been made yet."""
    _, root = _chain_paths(chain_folder, output_folder, ROOT)
    path = _movie_path(root, suffix=SUFFIX)
    if not os.path.isfile(path):
        raise FileNotFoundError(
            "%s: no movie yet in %s. Press Recreate movie." % (PREFIX, root))
    return root, path


def _size(path):
    try:
        return os.path.getsize(path)
    except OSError:
        return None


def _movie_joins(found, n, made):
    """Frames in the joined movie where each join lands, for the player's
    markers. None when the record has no join to place, or the clips have
    changed since the movie was made."""
    if n < 2 or not made:
        return None
    stamps = [plan.stamp(found[k]) for k in range(1, n + 1)]
    if made.get("clips") != stamps:
        return None
    try:
        counts = [pixel_frames(plan.latent_video_shape(found[k])[0])
                  for k in range(1, n + 1)]
        spans = plan.picture_spans(counts, int(made.get("overlap") or 0),
                                   int(made.get("geiru_drop_last") or 0))
    except (OSError, ValueError):
        return None
    joins, at = [], 0
    for first, end in spans[:-1]:
        at += end - first
        joins.append(at)
    return joins


def movie_status(chain_folder, output_folder=""):
    """What the Chain Movie panel shows: the chain, and the movie on disk."""
    low, root = _chain_paths(chain_folder, output_folder, ROOT)
    _check_root(root)
    kind, found = plan.chain_kind(low)
    n = plan.chain_length(found)
    plan.migrate_frames(root, n)
    pin, pin_problem = plan.chain_pin(kind, found, n)
    drop, drop_problem = plan.chain_drop(found, n)
    out_rel = os.path.relpath(root, folder_paths.get_output_directory()
                              ).replace(os.sep, "/")
    path = _movie_path(root, suffix=SUFFIX)
    stamp = plan.stamp(path)
    made = plan.read_json(os.path.join(root, "chain.json")).get("movie") or {}
    movie = None
    if stamp:
        movie = {"subfolder": out_rel, "filename": os.path.basename(path),
                 "v": stamp, "size": _size(path),
                 "codec": made.get("codec"),
                 "encoder": made.get("encoder"),
                 "joins": _movie_joins(found, n, made)}
    return {"clips": n, "kind": kind, "pin": pin, "geiru_drop": drop,
            "pin_error": pin_problem or drop_problem, "output": out_rel,
            "movie": movie, "fps": plan.FPS, "gpu": gpu_encoders()}


def movie_preview(chain_folder, output_folder="", gpu=False):
    """A browser-friendly H.264 copy of the movie, for the player when the
    browser cannot show the real file (H.265, ProRes). Kept in ComfyUI's
    temp folder, made once per version of the file."""
    _, path = _movie_file(chain_folder, output_folder)
    folder = os.path.join(folder_paths.get_temp_directory(), PREVIEW_SUBDIR)
    os.makedirs(folder, exist_ok=True)
    name = preview_name(path)
    make_preview(path, os.path.join(folder, name), bool(gpu))
    return {"filename": name, "subfolder": PREVIEW_SUBDIR, "type": "temp"}


def movie_frame(chain_folder, output_folder, frame):
    """One frame of the movie as PNG bytes, for dragging out of the
    player."""
    return grab_frame(_movie_file(chain_folder, output_folder)[1],
                      int(frame))


class MiniMaxH3ChainMovie:
    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "vae": ("VAE", {
                    "tooltip": "The H3 video VAE. Each clip is decoded from "
                               "its saved latent and then joined."}),
                "chain_folder": ("STRING", {
                    "default": "h3_context",
                    "tooltip": "The chain to join, under ComfyUI's output "
                               "folder: the folder Save Latent wrote to, or "
                               "another Chain Upscale's output folder."}),
                "output_folder": ("STRING", {
                    "default": "",
                    "tooltip": "Where the movie goes, under ComfyUI's output "
                               "folder. Empty: h3_chain_movie/<chain name>. "
                               "Use a folder of its own, not Chain "
                               "Upscale's."}),
                "pin_length": (list(plan.PIN_LENGTHS), {
                    "default": "22",
                    "tooltip": "Only used when the chain did not record it. "
                               "Set it to the context_length the chain was "
                               "made with."}),
                "geiru_drop_last": (list(GEIRU_DROP), {
                    "default": "off",
                    "tooltip": "Read from the chain when it records it. Set "
                               "it by hand only for chains that do not, such "
                               "as ones made with Geiru Context: 17 if the "
                               "chain used drop_last 17, off otherwise."}),
                "sound": (list(plan.SOUND), {
                    "default": "chain audio",
                    "tooltip": "chain audio: the chain's own sound, needs "
                               "audio_vae. silent: no sound. A wired "
                               "soundtrack replaces the movie's sound either "
                               "way."}),
                "codec": (list(plan.CODECS), {
                    "default": "H.264",
                    "tooltip": "H.264 plays almost everywhere. H.265 makes "
                               "smaller files but encodes slower. ProRes "
                               "makes a large, near lossless .mov for editing "
                               "software and ignores CRF, Speed and Audio."}),
                "crf": ("INT", {
                    "default": CRF_DEFAULT, "min": 0, "max": 51,
                    "tooltip": "Picture quality. Lower is better and makes "
                               "bigger files. 23 is a quick draft. Avoid 0: "
                               "huge files that many players will not play."}),
                "encoder_speed": (list(ENCODER_SPEEDS), {
                    "default": "slow",
                    "tooltip": "CPU encoding only. Slower makes smaller "
                               "files at the same quality."}),
                "audio_kbps": (list(AUDIO_KBPS), {
                    "default": "320",
                    "tooltip": "Sound quality. 192 is fine for sharing, 320 "
                               "is the best."}),
                "keep_frames": ("BOOLEAN", {
                    "default": True, "label_on": "keep", "label_off": "delete",
                    "tooltip": "Keep the PNG frames after the movie is made. "
                               "Deleting saves disk space, but changing a "
                               "Video setting later means decoding again."}),
                "gpu_encode": ("BOOLEAN", {
                    "default": True, "label_on": "on", "label_off": "off",
                    "tooltip": "Encode on an NVIDIA card when possible. Much "
                               "faster on long chains. Falls back to the CPU "
                               "if it fails. Switching it re-encodes."}),
                "upscale": ("FLOAT", {
                    "default": 1.0, "min": 1.0, "max": 4.0, "step": 0.05,
                    "tooltip": "1.0 keeps the chain's own resolution. Above "
                               "1.0 upscales each latent before the movie is "
                               "decoded, with the same tiled upscaler H3 "
                               "Chain Upscale uses. Rounds to the nearest 32 "
                               "pixels; a value that rounds back to the "
                               "chain's size is skipped."}),
                "upscale_model": (upscale_list() or [""], {
                    "tooltip": "The H3 latent upscaler, from "
                               "models/latent_upscale_models. Only used when "
                               "Upscale is above 1.0."}),
            },
            "optional": {
                "audio_vae": ("VAE", {
                    "tooltip": "The H3 audio VAE. Needed for chain audio."}),
                "soundtrack": ("AUDIO", {
                    "tooltip": "An audio file to use as the movie's sound "
                               "instead of the chain's. Cut or padded to "
                               "fit."}),
            },
            "hidden": {"unique_id": "UNIQUE_ID"},
        }

    RETURN_TYPES = ()
    FUNCTION = "run"
    OUTPUT_NODE = True
    CATEGORY = "latent/minimax"
    DESCRIPTION = (
        "Experimental. Joins a finished chain's latents into one movie "
        "with the same seamless cuts as H3 Chain Upscale's movie. At "
        "Upscale 1.0 it is the chain's own resolution; above 1.0 the "
        "latents are upscaled first.")

    @classmethod
    def IS_CHANGED(cls, **kwargs):
        # the work depends on files on disk, which the node checks itself
        return float("NaN")

    def run(self, vae, chain_folder, output_folder, pin_length,
            geiru_drop_last, sound, codec, crf, encoder_speed, audio_kbps,
            keep_frames, gpu_encode, upscale=1.0, upscale_model="",
            audio_vae=None, soundtrack=None, unique_id=None):
        low, root = _chain_paths(chain_folder, output_folder, ROOT)
        if os.path.normcase(os.path.realpath(root)) == os.path.normcase(
                os.path.realpath(low)):
            raise ValueError(
                "%s: output_folder must be a different folder from the chain "
                "itself. Leave it empty for output/%s/<chain folder>."
                % (PREFIX, ROOT))
        kind, found = plan.chain_kind(low)
        n = plan.chain_length(found)
        if n == 0:
            # an output node runs on every queue, including the run that
            # makes the first clip of a fresh chain, so wait for clips
            # instead of failing the prompt
            _LOG.info("%s: no clips in %s yet; nothing to join",
                      PREFIX, low)
            return {"ui": {"text": ["No clips in the chain yet; "
                                    "nothing to join."]}}
        _check_root(root)
        plan.migrate_frames(root, n)

        # the pin and the Geiru drop recorded in the chain win; the node's
        # settings are the fallback for chains saved without them
        recorded, problem = plan.chain_pin(kind, found, n)
        if problem:
            raise ValueError("%s: %s" % (PREFIX, problem))
        overlap = recorded if recorded is not None else int(pin_length)
        if recorded is not None and recorded != int(pin_length):
            _LOG.info("%s: using the %d frame pin recorded in the chain, "
                      "not the %s frame Pin setting", PREFIX, recorded,
                      pin_length)
        if steps_for_frames(overlap) is None:
            raise ValueError("%s: pin_length must be 5, 22, 39 or 56."
                             % PREFIX)

        recorded_drop, problem = plan.chain_drop(found, n)
        if problem:
            raise ValueError("%s: %s" % (PREFIX, problem))
        setting_drop = GEIRU_DROP.get(str(geiru_drop_last), 0)
        drop = recorded_drop if recorded_drop is not None else setting_drop
        if recorded_drop is not None and recorded_drop != setting_drop:
            _LOG.info("%s: using the Geiru drop recorded in the chain (%s), "
                      "not the Geiru drop setting (%s)", PREFIX,
                      recorded_drop or "off", geiru_drop_last)

        latents = [found[i] for i in range(1, n + 1)]
        try:
            shapes = [plan.latent_video_shape(path) for path in latents]
        except (OSError, ValueError) as error:
            raise ValueError("%s: could not read the chain's clips: %s"
                             % (PREFIX, error))
        size = tuple(shapes[0][1:])
        if any(tuple(shape[1:]) != size for shape in shapes):
            raise ValueError(
                "%s: the chain mixes clip sizes (%s). A movie has to be one "
                "size." % (PREFIX, ", ".join(
                    "%dx%d" % (shape[2] * 16, shape[1] * 16)
                    for shape in shapes)))
        frame_counts = [pixel_frames(shape[0]) for shape in shapes]

        scale = round(float(upscale), 2)
        if not 1.0 <= scale <= 4.0:
            raise ValueError("%s: upscale must be 1.0 to 4.0." % PREFIX)
        up = None
        if scale > 1.0:
            out_size = (tile_plan.target_size(size[0], scale),
                        tile_plan.target_size(size[1], scale))
            if out_size == size:
                _LOG.info("%s: %.2fx rounds back to the chain's %dx%d; the "
                          "movie stays at the chain's own resolution",
                          PREFIX, scale, size[1] * 16, size[0] * 16)
                scale = 1.0
            elif not upscale_model:
                raise ValueError(
                    "%s: upscale is %.2fx, so pick an upscale model."
                    % (PREFIX, scale))
            else:
                up = (upscale_model, scale)
        frames_key = None
        if up:
            frames_key = "%s|%s" % (plan.scale_key(scale), upscale_model)

        if sound == "chain audio" and audio_vae is None:
            raise ValueError(
                "%s: sound is chain audio but audio_vae is not wired. Wire "
                "the H3 audio VAE, or set sound to silent." % PREFIX)
        if codec not in plan.CODECS:
            raise ValueError("%s: unknown codec." % PREFIX)
        encode = _encode_from({"codec": codec, "crf": crf,
                               "encoder_speed": encoder_speed,
                               "audio_kbps": audio_kbps,
                               "gpu_encode": bool(gpu_encode)})
        if encode is None:
            raise ValueError(
                "%s: CRF must be 0 to 51, with a listed Speed and Audio."
                % PREFIX)

        os.makedirs(root, exist_ok=True)
        record_path, _ = _chain_record(root, low)
        _drop_changed_frames(root, latents, frames_key)
        # a chain of one clip has no join, so its pin and drop must not
        # shrink the only clip (or reject a clip shorter than the pin)
        join_overlap = overlap if n > 1 else 0
        join_drop = drop if n > 1 else 0
        movie = join_movie(
            root, record_path, latents, frame_counts, join_overlap, vae,
            audio_vae, sound, soundtrack, codec, encode, int(crf),
            encoder_speed, audio_kbps, keep_frames, bool(gpu_encode),
            lambda stage: _report(unique_id, stage),
            drop=join_drop, suffix=SUFFIX, upscale=up)
        _report(unique_id, "done")
        return {"ui": {"text": [movie]}}


def register_movie_routes():
    """The Chain Movie panel's routes: POST status and preview, GET
    frame."""
    try:
        from aiohttp import web
        from server import PromptServer
    except ImportError:
        return
    server = getattr(PromptServer, "instance", None)
    if server is None or getattr(register_movie_routes, "_done", False):
        return

    import asyncio

    from .csrf_guard import require_same_origin

    async def _off_loop(work, *args):
        # file reads and preview copies run beside ComfyUI's server, so the
        # page never stalls on them
        return await asyncio.get_running_loop().run_in_executor(
            None, work, *args)

    def _folders(data):
        folder = data.get("chain_folder") or "h3_context"
        output = data.get("output_folder") or ""
        return folder, output if isinstance(output, str) else ""

    @server.routes.post("/h3_motion_context/movie_status")
    @require_same_origin
    async def _status_route(request):
        data = await request.json()
        folder, output = _folders(data)
        try:
            return web.json_response(
                await _off_loop(movie_status, folder, output))
        except (OSError, ValueError) as error:
            return web.json_response({"error": str(error)}, status=400)

    @server.routes.post("/h3_motion_context/movie_preview")
    @require_same_origin
    async def _preview_route(request):
        data = await request.json()
        folder, output = _folders(data)
        try:
            return web.json_response(await _off_loop(
                movie_preview, folder, output, bool(data.get("gpu"))))
        except (OSError, ValueError, ImportError) as error:
            return web.json_response({"error": str(error)}, status=400)

    @server.routes.get("/h3_motion_context/movie_frame")
    async def _frame_route(request):
        # read only, like /view: the frame dragged out of the player
        q = request.rel_url.query
        try:
            body = await _off_loop(
                movie_frame, q.get("chain_folder") or "h3_context",
                q.get("output_folder") or "", int(q.get("frame") or 0))
        except (OSError, ValueError, ImportError) as error:
            return web.json_response({"error": str(error)}, status=400)
        return web.Response(body=body, content_type="image/png")

    register_movie_routes._done = True


NODE_CLASS_MAPPINGS = {
    "MiniMaxH3ChainMovie": MiniMaxH3ChainMovie,
}

NODE_DISPLAY_NAME_MAPPINGS = {
    "MiniMaxH3ChainMovie": "H3 Chain Movie (experimental)",
}
