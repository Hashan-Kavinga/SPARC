# SPARC: Scene-Guided Photon Acquisition and Sparse Representation for SP-LiDAR Compression

[![Project page](https://img.shields.io/badge/Project-page-green)](https://hashan-kavinga.github.io/SPARC/)
[![Paper](https://img.shields.io/badge/Paper-PDF-b31b1b)](static/pdf/SPARC_WACV2027.pdf)
![Code](https://img.shields.io/badge/Code-coming_soon-lightgrey)

> **SPARC: Scene-Guided Photon Acquisition and Sparse Representation for SP-LiDAR Compression**<br>
> Hashan K. Weerasooriya, Weijian Zhang, Stanley H. Chan<br>
> WACV 2027

**The code will be available soon.** For now, this repository hosts the
[project page](https://hashan-kavinga.github.io/SPARC/), with videos and interactive demos.

<p align="center"><img src="static/images/fig1_overview.png" alt="Overview of SPARC" width="90%"></p>

## Overview

SPARC compresses single-photon (SPAD) LiDAR data in two ways:

- **in time**, with **STC**, a learned sparse temporal code: each pixel's 1024-bin histogram is represented by
  s = 4 coefficients over a learned 79 × 1024 dictionary;
- **in space**, by measuring only a fraction ρ of the pixels, chosen by **texture-aware** or **object-aware** sampling.

A network, SparseSPADNet, reconstructs full-resolution depth and reflectivity from these codes in one pass.

## Results

Depth and reflectivity on CARLA driving scenes, compared with other temporal codes:

<p align="center"><img src="static/images/fig_results_baselines.jpg" alt="Results on CARLA" width="100%"></p>

## Data

| Dataset | Used for |
|---|---|
| [EventScape](https://rpg.ifi.uzh.ch/RAMNet.html) (CARLA driving scenes with aligned RGB and depth) | training, validation and the main test results |

SPAD histograms are simulated from the depth and RGB images:

| Setting | Value |
|---|---|
| Range / histogram | 6 m, 1024 bins of 39 ps |
| Laser pulse σ | 0.27 ns |
| Scene depth (CARLA) | 1.2–4.8 m |
| Test photon levels (S, B) | (10, 4), (20, 20), (15, 150), (10, 1000) photons per pixel |

S is the mean number of signal photons per pixel and B the mean number of background photons (η in the paper).

## Code

Coming soon. The release will include:

- the STC dictionaries, and the code that learns them;
- texture-aware and object-aware sampling;
- training and testing on CARLA (EventScape);
- the STC test under detector pile-up and dead time;
- the comparison of STC with other temporal coding schemes.

## Citation

```bibtex
@inproceedings{sparc2027,
  title     = {SPARC: Scene-Guided Photon Acquisition and Sparse Representation for SP-LiDAR Compression},
  author    = {Weerasooriya, Hashan K. and Zhang, Weijian and Chan, Stanley H.},
  booktitle = {IEEE/CVF Winter Conference on Applications of Computer Vision (WACV)},
  year      = {2027}
}
```

If you use the dataset, please also cite EventScape (Gehrig et al., *Combining Events and Frames using Recurrent
Asynchronous Multimodal Networks for Monocular Depth Prediction*, RA-L 2021).

The project page is built with the [Nerfies](https://github.com/nerfies/nerfies.github.io) and
[MagicTime](https://pku-yuangroup.github.io/MagicTime/) templates, with a style inspired by the
[IPE project page](https://inverse-physics-engine.github.io/).
