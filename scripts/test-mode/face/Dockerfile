# Face renderer image (TEST MODE). MuseTalk 1.5's dependencies on PyTorch 2.0.1 / CUDA 11.7, as
# its README recommends. The MuseTalk code and weights are NOT baked in: they are mounted at
# run time from a folder outside this repo (EW_FACE_RUNTIME), so the image holds no model and
# no media. Build: docker build -t ew-face scripts/test-mode/face
FROM pytorch/pytorch:2.0.1-cuda11.7-cudnn8-runtime
ENV DEBIAN_FRONTEND=noninteractive PIP_NO_CACHE_DIR=1 PYTHONUNBUFFERED=1
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg libgl1 libglib2.0-0 \
 && rm -rf /var/lib/apt/lists/*
RUN pip install numpy==1.23.5 opencv-python==4.9.0.80 diffusers==0.30.2 accelerate==0.28.0 \
    transformers==4.39.2 huggingface_hub==0.30.2 librosa==0.11.0 soundfile==0.12.1 \
    einops==0.8.1 omegaconf scipy pillow websockets==12.0
# mmpose (DWPose landmarks) is only used once per avatar, at preparation time.
RUN pip install -U openmim \
 && pip install --no-build-isolation chumpy \
 && mim install mmengine "mmcv==2.0.1" "mmdet==3.1.0" "mmpose==1.1.0"
RUN pip install numpy==1.23.5 opencv-python==4.9.0.80
WORKDIR /rt/MuseTalk
