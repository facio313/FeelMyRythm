#pragma once

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <vector>

namespace fmr {

struct ClickEvent {
    double atTimeSec;
    int kind;
};

inline double durationFor(int kind) {
    switch (kind) {
        case 0: return 0.055;
        case 1: return 0.045;
        case 2: return 0.028;
        default: return 0.060;
    }
}

inline float clickSample(int kind, double time) {
    constexpr double pi = 3.14159265358979323846;
    double frequency;
    double overtoneRatio;
    double gain;
    double decay;
    switch (kind) {
        case 0:
            frequency = 1760.0; overtoneRatio = 2.1; gain = 0.95; decay = 78.0; break;
        case 1:
            frequency = 1180.0; overtoneRatio = 2.4; gain = 0.72; decay = 78.0; break;
        case 2:
            frequency = 760.0; overtoneRatio = 1.7; gain = 0.46; decay = 115.0; break;
        default:
            frequency = 2240.0; overtoneRatio = 1.45; gain = 0.82; decay = 78.0; break;
    }
    const double attack = std::min(1.0, time / 0.0008);
    const double envelope = attack * std::exp(-time * decay);
    const double primary = std::sin(2.0 * pi * frequency * time);
    const double overtone = std::sin(2.0 * pi * frequency * overtoneRatio * time + 0.35);
    const double noiseSeed = std::sin((std::floor(time * 48'000.0) + 1.0) * 12.9898) * 43'758.5453;
    const double noise = ((noiseSeed - std::floor(noiseSeed)) * 2.0 - 1.0) * std::exp(-time * 260.0);
    return static_cast<float>(gain * envelope * (0.68 * primary + 0.24 * overtone + 0.08 * noise));
}

// The callback and host test both supply a zeroed interleaved output block.
inline void mixClicks(
    const std::vector<ClickEvent>& events,
    float* output,
    int32_t numFrames,
    int32_t channels,
    int32_t sampleRate,
    double presentationStart,
    float volume
) {
    const double presentationEnd = presentationStart
        + static_cast<double>(numFrames) / static_cast<double>(sampleRate);

    const auto first = std::lower_bound(
        events.begin(),
        events.end(),
        presentationStart - 0.061,
        [](const ClickEvent& event, double time) { return event.atTimeSec < time; }
    );
    for (auto event = first; event != events.end() && event->atTimeSec < presentationEnd; ++event) {
        const double duration = durationFor(event->kind);
        for (int32_t frame = 0; frame < numFrames; ++frame) {
            const double eventTime = presentationStart
                + static_cast<double>(frame) / static_cast<double>(sampleRate)
                - event->atTimeSec;
            if (eventTime < 0 || eventTime >= duration) continue;
            const float sample = volume * clickSample(event->kind, eventTime);
            for (int32_t channel = 0; channel < channels; ++channel) {
                output[frame * channels + channel] += sample;
            }
        }
    }
}

}  // namespace fmr
