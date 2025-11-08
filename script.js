// ============================================
// HAND TRACKING VARIABLES
// ============================================
let hands = null;
let camera = null;
let currentRotation = "none";
let previousAngles = [];
let rotationHistory = [];
let frameTimestamps = [];
let totalRotation = 0;
let rotationVelocity = 0; // Degrees per second

const SMOOTHING_WINDOW = 5;
const ANGLE_THRESHOLD = 1;
const SPEED_CALCULATION_FRAMES = 10;

// ============================================
// AUDIO PLAYBACK VARIABLES
// ============================================
const params = {
    playback: {
        speed: 1.0,
    },
    navigation: {
        segmentDuration: 1.5, // Shorter chunks for faster response
        segmentStep: 2.5, // Larger steps to reduce chunk frequency and improve responsiveness
        segmentIntervalMs: 1200,
        maxActiveSources: 3, // Limit overlapping chunks for performance (max 3 queued)
        fadeDuration: 0.2, // Shorter fade for quicker transitions
        minSpeed: -4,
        maxSpeed: 4,
        minReverseSpeed: 0.15, // Minimum speed threshold for reverse playback
    },
    filter: {
        activationThreshold: 0.2, // Lower threshold for faster response
        deactivationThreshold: 0.1, // Lower threshold for faster response
        deadband: 0.1, // Smaller deadband for better sensitivity
        latchDurationMs: 500, // Shorter latch for quicker response
        crossfadeDurationMs: 100, // Faster crossfade
        medianWindowSize: 3, // Smaller window for less lag
        minAdaptiveAlpha: 0.05, // Higher alpha for faster response
        maxAdaptiveAlpha: 0.2, // Higher alpha for faster response
    },
};

// Manual mode flag to prevent hand gestures from overriding manual controls
let manualModeActive = false;

// State machine constants
const STATE = {
    IDLE: "IDLE",
    STARTING_FORWARD: "STARTING_FORWARD",
    PLAYING_FORWARD: "PLAYING_FORWARD",
    STARTING_REVERSE: "STARTING_REVERSE",
    PLAYING_REVERSE: "PLAYING_REVERSE",
    TRANSITIONING: "TRANSITIONING",
    LATCHED: "LATCHED",
    STOPPING: "STOPPING",
};

let audioContext;
let audioBuffer;
let currentSource = null;
let isPlaying = false;
let navigationSpeed = 0; // Start at 0 (paused)
let filteredSpeed = 0; // Smoothed speed value
let filterAlpha = 0.15; // Alpha for exponential smoothing - INCREASED for faster response
let startTime = 0;
let pauseTime = 0;
let animationFrame = null;
let scheduleTimeout = null;
let prevNavigationSpeed = 0;
const activeSources = new Set();
const MIN_AUDIBLE_FORWARD_RATE = 0.2;
const FORWARD_PAUSE_THRESHOLD = 0.05;

// Advanced filtering system variables
let previousFilteredPositions = Array(5).fill({ x: 0, y: 0 });
let previousSpeeds = Array(10).fill(0);
let lastNonZeroSpeed = 0;
let signalLatchTimer = null;
let currentState = STATE.IDLE;
let stateEntryTime = Date.now();
let adaptiveFilterAlpha = 0.03;
let lastValidSpeed = 0;
let speedConfidence = 0;
let crossfadeStartTime = 0;
let crossfadeEndTime = 0;
let crossfadeFromSpeed = 0;
let crossfadeToSpeed = 0;

// ============================================
// DOM ELEMENTS
// ============================================
const videoElement = document.getElementById("inputVideo");
const canvasElement = document.getElementById("outputCanvas");
const canvasCtx = canvasElement.getContext("2d");
const rotationText = document.getElementById("rotationText");
const currentDirection = document.getElementById("currentDirection");
const angleDisplay = document.getElementById("angleDisplay");
const rotationSpeedDisplay = document.getElementById("rotationSpeed");
const fingerStatus = document.getElementById("fingerStatus");
const detectionStatus = document.getElementById("detectionStatus");
const loadingMessage = document.getElementById("loadingMessage");
const errorMessage = document.getElementById("errorMessage");
const mainContent = document.getElementById("mainContent");

const audioFileInput = document.getElementById("audioFile");
const htmlAudioElement = document.getElementById("htmlAudioElement");
const controls = document.getElementById("controls");
const playBtn = document.getElementById("playBtn");
const pauseBtn = document.getElementById("pauseBtn");
const resetBtn = document.getElementById("resetBtn");
const seekBar = document.getElementById("seekBar");
const speedValue = document.getElementById("speedValue");
const filteredSpeedValue = document.getElementById("filteredSpeedValue");
const alphaSlider = document.getElementById("alphaSlider");
const playbackStateDisplay = document.getElementById("playbackState");
const currentTimeDisplay = document.getElementById("currentTime");
const durationDisplay = document.getElementById("duration");
const loadDefaultBtn = document.getElementById("loadDefaultBtn");

const segmentDurationInput = document.getElementById("segmentDuration");
const segmentStepInput = document.getElementById("segmentStep");
const segmentIntervalInput = document.getElementById("segmentInterval");
const fadeDurationInput = document.getElementById("fadeDuration");

const stateFriendlyNames = {
    [STATE.IDLE]: "Idle",
    [STATE.STARTING_FORWARD]: "Starting (Forward)",
    [STATE.PLAYING_FORWARD]: "Playing Forward",
    [STATE.STARTING_REVERSE]: "Starting (Reverse)",
    [STATE.PLAYING_REVERSE]: "Playing Reverse",
    [STATE.TRANSITIONING]: "Transitioning",
    [STATE.LATCHED]: "Latched",
    [STATE.STOPPING]: "Stopping",
};

function updatePlaybackStateDisplay(state = currentState) {
    if (!playbackStateDisplay) return;
    const label = stateFriendlyNames[state] || state.replace(/_/g, " ");
    playbackStateDisplay.textContent = label;
}

function setPlaybackState(newState) {
    if (currentState !== newState) {
        currentState = newState;
        updatePlaybackStateDisplay();
    }
}

updatePlaybackStateDisplay();

// Function to update the control mode display
function updateControlModeDisplay() {
    const controlModeElement = document.getElementById("controlMode");
    if (controlModeElement) {
        controlModeElement.textContent = manualModeActive
            ? "Manual"
            : "Gesture";
        controlModeElement.style.color = manualModeActive
            ? "#fbbf24"
            : "#34d399";
    }
}

// Initialize the control mode display on page load
document.addEventListener("DOMContentLoaded", () => {
    updateControlModeDisplay();
});

// ============================================
// INITIALIZATION
// ============================================
audioContext = new (window.AudioContext || window.webkitAudioContext)();

// ============================================
// HAND TRACKING FUNCTIONS
// ============================================
function showError(message) {
    errorMessage.textContent = message;
    errorMessage.style.display = "block";
    loadingMessage.style.display = "none";
    console.error(message);
}

function hideLoading() {
    loadingMessage.style.display = "none";
    mainContent.style.display = "grid";
}

async function initializeHands() {
    try {
        if (typeof Hands === "undefined") {
            throw new Error(
                "MediaPipe Hands library failed to load. Please check your internet connection."
            );
        }

        hands = new Hands({
            locateFile: (file) => {
                return `https://cdn.jsdelivr.net/npm/@mediapipe/hands/${file}`;
            },
        });

        hands.setOptions({
            maxNumHands: 1,
            modelComplexity: 1,
            minDetectionConfidence: 0.7,
            minTrackingConfidence: 0.7,
        });

        hands.onResults(onResults);

        if (typeof Camera === "undefined") {
            throw new Error("MediaPipe Camera utility failed to load.");
        }

        camera = new Camera(videoElement, {
            onFrame: async () => {
                await hands.send({ image: videoElement });
            },
            width: 640,
            height: 480,
        });

        await camera.start();
        hideLoading();
    } catch (error) {
        console.error("Initialization error:", error);
        showError(
            `Error: ${error.message}. Please refresh the page and try again.`
        );
    }
}

function onResults(results) {
    canvasElement.width = videoElement.videoWidth;
    canvasElement.height = videoElement.videoHeight;

    canvasCtx.save();
    canvasCtx.clearRect(0, 0, canvasElement.width, canvasElement.height);
    canvasCtx.drawImage(
        results.image,
        0,
        0,
        canvasElement.width,
        canvasElement.height
    );

    if (results.multiHandLandmarks && results.multiHandLandmarks.length > 0) {
        const landmarks = results.multiHandLandmarks[0];

        drawConnectors(canvasCtx, landmarks, HAND_CONNECTIONS, {
            color: "rgba(255, 255, 255, 0.3)",
            lineWidth: 2,
        });
        drawLandmarks(canvasCtx, landmarks, {
            color: "rgba(255, 255, 255, 0.5)",
            lineWidth: 1,
            radius: 2,
        });

        highlightIndexFinger(landmarks);
        detectIndexFingerRotation(landmarks);
    } else {
        fingerStatus.textContent = "❌";
        resetRotationState();
        updateAudioSpeedFromHand(0); // Stop when no hand detected
    }

    canvasCtx.restore();
}

function highlightIndexFinger(landmarks) {
    const indexFingerPoints = [5, 6, 7, 8];

    for (let i = 0; i < indexFingerPoints.length - 1; i++) {
        const start = landmarks[indexFingerPoints[i]];
        const end = landmarks[indexFingerPoints[i + 1]];

        canvasCtx.beginPath();
        canvasCtx.strokeStyle = "#00ff00";
        canvasCtx.lineWidth = 5;
        canvasCtx.moveTo(
            start.x * canvasElement.width,
            start.y * canvasElement.height
        );
        canvasCtx.lineTo(
            end.x * canvasElement.width,
            end.y * canvasElement.height
        );
        canvasCtx.stroke();
    }

    indexFingerPoints.forEach((idx) => {
        const point = landmarks[idx];
        canvasCtx.beginPath();
        canvasCtx.fillStyle = "#00ff00";
        canvasCtx.arc(
            point.x * canvasElement.width,
            point.y * canvasElement.height,
            8,
            0,
            2 * Math.PI
        );
        canvasCtx.fill();
    });

    fingerStatus.textContent = "✅";
    console.log(
        "HAND DETECTION: Hand detected, rotation velocity:",
        rotationVelocity.toFixed(2)
    );

    // Improved auto-start logic with better sensitivity
    if (!isPlaying && audioBuffer) {
        console.log(
            "AUTO-START CHECK: Rotation velocity:",
            rotationVelocity.toFixed(2),
            "Threshold: 15"
        );
        // Only auto-start if we detect a clear intentional movement
        if (Math.abs(rotationVelocity) > 15) {
            // Determine initial direction based on rotation
            const initialDirection = rotationVelocity < 0 ? 1 : -1; // Inverted due to mirroring
            const initialSpeed =
                initialDirection *
                Math.min(1, Math.abs(rotationVelocity) / 100);

            console.log(
                "AUTO-START: Triggering playback with direction:",
                initialDirection,
                "speed:",
                initialSpeed.toFixed(2)
            );

            // Set initial state based on direction
            setPlaybackState(
                initialDirection > 0
                    ? STATE.STARTING_FORWARD
                    : STATE.STARTING_REVERSE
            );
            stateEntryTime = Date.now();

            // Set speeds
            navigationSpeed = initialSpeed;
            filteredSpeed = initialSpeed;
            speedValue.textContent = navigationSpeed.toFixed(2) + "x";
            filteredSpeedValue.textContent = filteredSpeed.toFixed(2) + "x";

            // Start playback
            startPlayback();
        }
    }
}

function detectIndexFingerRotation(landmarks) {
    const indexTip = landmarks[8];
    const indexMCP = landmarks[5];
    const wrist = landmarks[0];

    const angle = calculateAngle(wrist, indexMCP, indexTip);

    previousAngles.push(angle);
    frameTimestamps.push(Date.now());

    if (previousAngles.length > SMOOTHING_WINDOW) {
        previousAngles.shift();
        frameTimestamps.shift();
    }

    if (previousAngles.length >= 2) {
        const angleDiff = calculateAngleDifference(
            previousAngles[previousAngles.length - 2],
            previousAngles[previousAngles.length - 1]
        );

        rotationHistory.push(angleDiff);
        if (rotationHistory.length > SPEED_CALCULATION_FRAMES) {
            rotationHistory.shift();
        }

        totalRotation += angleDiff;
        angleDisplay.textContent = `${Math.round(totalRotation)}°`;

        if (frameTimestamps.length >= 2) {
            const timeDiff =
                (frameTimestamps[frameTimestamps.length - 1] -
                    frameTimestamps[0]) /
                1000;
            const totalAngleChange = rotationHistory.reduce(
                (sum, val) => sum + val,
                0
            );
            rotationVelocity = totalAngleChange / timeDiff;
            rotationSpeedDisplay.textContent = `${Math.round(
                Math.abs(rotationVelocity)
            )}°/s`;

            // Map rotation velocity to audio speed
            // Exit manual mode if user starts using hand gestures
            if (manualModeActive && Math.abs(rotationVelocity) > 15) {
                console.log(
                    "MANUAL MODE: Deactivated by gesture detection (velocity:",
                    rotationVelocity.toFixed(2),
                    "°/s)"
                );
                manualModeActive = false;
                updateControlModeDisplay();
            }
            updateAudioSpeedFromHand(rotationVelocity);
        }

        // Update rotation direction display (inverted for mirrored video)
        if (Math.abs(angleDiff) > ANGLE_THRESHOLD) {
            if (angleDiff > 0) {
                setRotation("counterclockwise");
            } else {
                setRotation("clockwise");
            }
        } else {
            const trend = rotationHistory
                .slice(-5)
                .reduce((sum, val) => sum + val, 0);
            if (Math.abs(trend) > ANGLE_THRESHOLD) {
                setRotation(trend > 0 ? "counterclockwise" : "clockwise");
            }
        }
    }
}

function calculateAngle(p1, p2, p3) {
    const angle = (Math.atan2(p3.y - p2.y, p3.x - p2.x) * 180) / Math.PI;
    return angle;
}

function calculateAngleDifference(angle1, angle2) {
    let diff = angle2 - angle1;
    while (diff > 180) diff -= 360;
    while (diff < -180) diff += 360;
    return diff;
}

function setRotation(direction) {
    if (currentRotation === direction) return;

    currentRotation = direction;

    if (direction === "clockwise") {
        rotationText.textContent = "↻ Forward";
        detectionStatus.style.background = "rgba(74, 222, 128, 0.8)";
        currentDirection.innerHTML =
            '<span class="rotation-indicator arrow-cw clockwise">↻</span>';
        currentDirection.classList.add("clockwise");
        currentDirection.classList.remove("counterclockwise");
    } else if (direction === "counterclockwise") {
        rotationText.textContent = "↺ Reverse";
        detectionStatus.style.background = "rgba(248, 113, 113, 0.8)";
        currentDirection.innerHTML =
            '<span class="rotation-indicator arrow-ccw counterclockwise">↺</span>';
        currentDirection.classList.add("counterclockwise");
        currentDirection.classList.remove("clockwise");
    }
}

function resetRotationState() {
    currentRotation = "none";
    rotationText.textContent = "No Hand Detected";
    detectionStatus.style.background = "rgba(0, 0, 0, 0.8)";
    currentDirection.innerHTML = '<span class="rotation-indicator">⊙</span>';
    currentDirection.classList.remove("clockwise", "counterclockwise");
    previousAngles = [];
    rotationHistory = [];
    frameTimestamps = [];
    totalRotation = 0;
    rotationVelocity = 0;
    angleDisplay.textContent = "0°";
    rotationSpeedDisplay.textContent = "0°/s";
    setPlaybackState(STATE.IDLE);
}

// ============================================
// AUDIO SPEED CONTROL FROM HAND - ADVANCED FILTERING SYSTEM
// ============================================

// Enhanced tremor filtering combining median and low-pass filters
function medianFilter(velocity) {
    // Add the new velocity to the history
    previousSpeeds.push(velocity);
    if (previousSpeeds.length > params.filter.medianWindowSize) {
        previousSpeeds.shift();
    }

    // First apply median filter to remove outliers and spikes
    const sortedVelocities = [...previousSpeeds].sort((a, b) => a - b);
    const medianValue =
        sortedVelocities[Math.floor(sortedVelocities.length / 2)];

    // Then apply weighted moving average for smoother transitions
    // Give more weight to the median and less to extreme values
    let weightedSum = 0;
    let weightSum = 0;

    for (let i = 0; i < previousSpeeds.length; i++) {
        // Calculate weight based on distance from median (closer = higher weight)
        const distance = Math.abs(previousSpeeds[i] - medianValue);
        const weight = 1 / (1 + distance);

        weightedSum += previousSpeeds[i] * weight;
        weightSum += weight;
    }

    // Return the combined filtered result
    return weightSum > 0 ? weightedSum / weightSum : medianValue;
}

// Calculate signal confidence based on consistency of recent values
function calculateConfidence(speed) {
    // Calculate variance in the recent speeds
    const mean =
        previousSpeeds.reduce((sum, val) => sum + val, 0) /
        previousSpeeds.length;
    const variance =
        previousSpeeds.reduce((sum, val) => sum + Math.pow(val - mean, 2), 0) /
        previousSpeeds.length;

    // Higher variance = lower confidence
    const varianceThreshold = 0.5;
    return Math.max(0, Math.min(1, 1 - variance / varianceThreshold));
}

// Apply adaptive filter based on signal confidence and velocity
function adaptiveFilter(speed, confidence) {
    // Adjust alpha based on confidence (higher confidence = less filtering)
    adaptiveFilterAlpha =
        params.filter.minAdaptiveAlpha +
        (params.filter.maxAdaptiveAlpha - params.filter.minAdaptiveAlpha) *
            confidence;

    // Apply exponential smoothing
    lastValidSpeed =
        lastValidSpeed * (1 - adaptiveFilterAlpha) +
        speed * adaptiveFilterAlpha;
    return lastValidSpeed;
}

// Apply hysteresis to prevent rapid toggling between states
function applyHysteresis(speed) {
    const absSpeed = Math.abs(speed);
    const direction = Math.sign(speed);

    console.log(
        "HYSTERESIS: Input speed",
        speed.toFixed(2),
        "Current state",
        currentState
    );

    // If we're in a playing state and speed drops below deactivation threshold, enter latched state
    if (
        (currentState === STATE.PLAYING_FORWARD ||
            currentState === STATE.PLAYING_REVERSE) &&
        absSpeed < params.filter.deactivationThreshold
    ) {
        console.log(
            "HYSTERESIS: Speed below threshold, entering latched state"
        );
        if (currentState !== STATE.LATCHED) {
            setPlaybackState(STATE.LATCHED);
            stateEntryTime = Date.now();
            lastNonZeroSpeed = filteredSpeed; // Remember the last speed for latching

            // Clear any existing latch timer
            if (signalLatchTimer) {
                clearTimeout(signalLatchTimer);
            }

            // Set up a timer to exit latched state after the latch duration
            signalLatchTimer = setTimeout(() => {
                if (currentState === STATE.LATCHED) {
                    setPlaybackState(STATE.STOPPING);
                    navigationSpeed = 0;
                    updateFilteredSpeed();
                }
            }, params.filter.latchDurationMs);

            return lastNonZeroSpeed; // Return the last non-zero speed during latching
        } else {
            // We're already in latched state, check if we should exit
            if (Date.now() - stateEntryTime > params.filter.latchDurationMs) {
                setPlaybackState(STATE.STOPPING);
                return 0;
            } else {
                return lastNonZeroSpeed;
            }
        }
    }
    // If speed exceeds activation threshold, exit latched state and enter playing state
    else if (absSpeed > params.filter.activationThreshold) {
        console.log(
            "HYSTERESIS: Exiting latched state, entering playing state. Direction:",
            direction
        );
        // Clear any existing latch timer
        if (signalLatchTimer) {
            clearTimeout(signalLatchTimer);
            signalLatchTimer = null;
        }

        // Determine the appropriate state based on direction
        if (direction > 0) {
            if (currentState !== STATE.PLAYING_FORWARD) {
                if (currentState === STATE.PLAYING_REVERSE) {
                    console.log(
                        "HYSTERESIS: Transitioning from reverse to forward"
                    );
                    setPlaybackState(STATE.TRANSITIONING);
                    initiateCrossfade(filteredSpeed, speed);
                } else if (currentState === STATE.STARTING_REVERSE) {
                    console.log(
                        "HYSTERESIS: Changing direction during startup from reverse to forward"
                    );
                    setPlaybackState(STATE.STARTING_FORWARD);
                    // Reset entry time to ensure proper transition timing
                    stateEntryTime = Date.now();
                } else {
                    setPlaybackState(STATE.STARTING_FORWARD);
                    // After 300ms, transition to PLAYING_FORWARD if still in STARTING_FORWARD
                    setTimeout(() => {
                        if (currentState === STATE.STARTING_FORWARD) {
                            setPlaybackState(STATE.PLAYING_FORWARD);
                            console.log(
                                "HYSTERESIS: Completed transition to PLAYING_FORWARD"
                            );
                        }
                    }, 300);
                }
                stateEntryTime = Date.now();
            }
        } else if (direction < 0) {
            if (currentState !== STATE.PLAYING_REVERSE) {
                if (currentState === STATE.PLAYING_FORWARD) {
                    console.log(
                        "HYSTERESIS: Transitioning from forward to reverse"
                    );
                    setPlaybackState(STATE.TRANSITIONING);
                    initiateCrossfade(filteredSpeed, speed);
                } else if (currentState === STATE.STARTING_FORWARD) {
                    console.log(
                        "HYSTERESIS: Changing direction during startup from forward to reverse"
                    );
                    setPlaybackState(STATE.STARTING_REVERSE);
                    // Reset entry time to ensure proper transition timing
                    stateEntryTime = Date.now();
                } else {
                    setPlaybackState(STATE.STARTING_REVERSE);
                    // After 300ms, transition to PLAYING_REVERSE if still in STARTING_REVERSE
                    setTimeout(() => {
                        if (currentState === STATE.STARTING_REVERSE) {
                            setPlaybackState(STATE.PLAYING_REVERSE);
                            console.log(
                                "HYSTERESIS: Completed transition to PLAYING_REVERSE"
                            );
                        }
                    }, 300);
                }
                stateEntryTime = Date.now();
            }
        }

        // Update the last non-zero speed
        lastNonZeroSpeed = speed;
        return speed;
    }
    // If we're in a transitioning state, handle the crossfade
    else if (currentState === STATE.TRANSITIONING) {
        const now = Date.now();
        if (now < crossfadeEndTime) {
            // Calculate crossfade progress (0 to 1)
            const progress =
                (now - crossfadeStartTime) /
                (crossfadeEndTime - crossfadeStartTime);
            // Linear interpolation between from and to speeds
            return (
                crossfadeFromSpeed * (1 - progress) +
                crossfadeToSpeed * progress
            );
        } else {
            // Crossfade complete, transition to appropriate playing state
            setPlaybackState(
                crossfadeToSpeed > 0
                    ? STATE.PLAYING_FORWARD
                    : STATE.PLAYING_REVERSE
            );
            return crossfadeToSpeed;
        }
    }
    // For other states or conditions, return the input speed
    return speed;
}

// Initialize an adaptive crossfade with audio ducking between two speeds
function initiateCrossfade(fromSpeed, toSpeed) {
    console.log(
        "CROSSFADE: Initiating adaptive crossfade from",
        fromSpeed.toFixed(2),
        "to",
        toSpeed.toFixed(2)
    );

    // Store the speed values for the crossfade
    crossfadeFromSpeed = fromSpeed;
    crossfadeToSpeed = toSpeed;

    // Calculate adaptive crossfade duration based on the speed difference
    // Larger speed differences need longer crossfades to sound smooth
    const speedDifference = Math.abs(fromSpeed - toSpeed);
    const adaptiveDuration =
        params.filter.crossfadeDurationMs *
        (1 + Math.min(1, speedDifference / 2));

    // Set the crossfade timing
    crossfadeStartTime = Date.now();
    crossfadeEndTime = crossfadeStartTime + adaptiveDuration;

    // Apply audio ducking by temporarily reducing volume during direction changes
    if (Math.sign(fromSpeed) !== Math.sign(toSpeed)) {
        // Only duck audio during direction changes
        const gainNode = audioContext.createGain();
        if (currentSource) {
            // Temporarily reduce volume to minimize artifacts
            currentSource.disconnect();
            currentSource.connect(gainNode);
            gainNode.connect(audioContext.destination);

            // Create ducking envelope
            gainNode.gain.setValueAtTime(1, audioContext.currentTime);
            gainNode.gain.linearRampToValueAtTime(
                0.7,
                audioContext.currentTime + 0.05
            );
            gainNode.gain.linearRampToValueAtTime(
                1,
                audioContext.currentTime + adaptiveDuration / 1000
            );
        }
    }
}

// Main function to update audio speed from hand rotation velocity
function updateAudioSpeedFromHand(velocity) {
    console.log("HAND ROTATION: Detected velocity", velocity.toFixed(2), "°/s");

    // Skip processing if manual mode is active
    if (manualModeActive) {
        console.log(
            "MANUAL MODE: Ignoring hand gesture (velocity:",
            velocity.toFixed(2),
            "°/s)"
        );
        return;
    }

    // Map rotation velocity to speed multiplier
    // Clockwise (negative velocity due to mirror) = forward (positive speed)
    // Counter-clockwise (positive velocity) = reverse (negative speed)

    const maxRotationSpeed = 360; // degrees per second for max audio speed

    // Stage 1: Noise Reduction with Median Filter
    const filteredVelocity = medianFilter(velocity);
    let targetSpeed =
        -(filteredVelocity / maxRotationSpeed) * params.navigation.maxSpeed;

    console.log(
        "SPEED CALCULATION: Filtered velocity",
        filteredVelocity.toFixed(2),
        "→ target speed",
        targetSpeed.toFixed(2)
    );

    // Clamp to speed limits
    targetSpeed = clamp(
        targetSpeed,
        params.navigation.minSpeed,
        params.navigation.maxSpeed
    );

    // Apply expanded deadband
    if (Math.abs(targetSpeed) < params.filter.deadband) {
        targetSpeed = 0;
    }

    // Stage 2: Calculate confidence in the signal
    speedConfidence = calculateConfidence(targetSpeed);

    // Stage 3: Apply adaptive filtering based on confidence
    let adaptiveSpeed = adaptiveFilter(targetSpeed, speedConfidence);

    // Stage 4: Apply hysteresis and state management
    let finalSpeed = applyHysteresis(adaptiveSpeed);

    // Update the navigation speed
    navigationSpeed = finalSpeed;
    speedValue.textContent = navigationSpeed.toFixed(2) + "x";

    // Apply exponential smoothing filter for final output
    updateFilteredSpeed();
}

// Apply final smoothing and update audio playback
function updateFilteredSpeed() {
    // Apply final smoothing with fixed alpha for consistent output
    filteredSpeed =
        filterAlpha * navigationSpeed + (1 - filterAlpha) * filteredSpeed;

    filteredSpeedValue.textContent = filteredSpeed.toFixed(2) + "x";

    // Update audio playback based on filtered speed
    if (isPlaying) {
        handleSpeedChange();
    }

    // Continue updating the filtered speed
    if (Math.abs(filteredSpeed - navigationSpeed) > 0.01) {
        requestAnimationFrame(updateFilteredSpeed);
    }
}

// ============================================
// AUDIO PLAYBACK FUNCTIONS
// ============================================
audioFileInput.addEventListener("change", async (e) => {
    const file = e.target.files[0];
    if (!file) return;

    stopPlayback();

    const arrayBuffer = await file.arrayBuffer();
    audioBuffer = await audioContext.decodeAudioData(arrayBuffer);

    const fileURL = URL.createObjectURL(file);
    htmlAudioElement.src = fileURL;
    htmlAudioElement.preservesPitch = true;
    htmlAudioElement.mozPreservesPitch = true;
    htmlAudioElement.webkitPreservesPitch = true;

    seekBar.max = audioBuffer.duration;
    seekBar.value = 0;
    pauseTime = 0;

    durationDisplay.textContent = formatTime(audioBuffer.duration);
    currentTimeDisplay.textContent = formatTime(0);

    controls.style.display = "block";
});

loadDefaultBtn.addEventListener("click", async () => {
    stopPlayback();
    audioFileInput.value = "";

    // Generate test tone
    const duration = 10;
    const sampleRate = 44100;
    const buffer = audioContext.createBuffer(
        2,
        duration * sampleRate,
        sampleRate
    );

    for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
        const data = buffer.getChannelData(channel);
        for (let i = 0; i < buffer.length; i++) {
            const t = i / sampleRate;
            // Create a melody that changes over time
            const freq1 = 440 * Math.pow(2, (Math.floor(t * 2) % 5) / 12);
            const freq2 = 440 * Math.pow(2, ((Math.floor(t * 2) % 5) + 7) / 12);
            const envelope = Math.min(t * 2, 1, (duration - t) * 2);
            data[i] =
                (Math.sin(2 * Math.PI * freq1 * t) * 0.3 +
                    Math.sin(2 * Math.PI * freq2 * t) * 0.2) *
                envelope;
        }
    }

    audioBuffer = buffer;

    const wavBuffer = bufferToWave(buffer, buffer.length);
    const blob = new Blob([wavBuffer], { type: "audio/wav" });
    const fileURL = URL.createObjectURL(blob);
    htmlAudioElement.src = fileURL;
    htmlAudioElement.preservesPitch = true;
    htmlAudioElement.mozPreservesPitch = true;
    htmlAudioElement.webkitPreservesPitch = true;

    seekBar.max = audioBuffer.duration;
    seekBar.value = 0;
    pauseTime = 0;

    durationDisplay.textContent = formatTime(audioBuffer.duration);
    currentTimeDisplay.textContent = formatTime(0);

    controls.style.display = "block";
});

function bufferToWave(abuffer, len) {
    const numOfChan = abuffer.numberOfChannels;
    const length = len * numOfChan * 2 + 44;
    const buffer = new ArrayBuffer(length);
    const view = new DataView(buffer);
    const channels = [];
    let sample;
    let offset = 0;
    let pos = 0;

    setUint32(0x46464952);
    setUint32(length - 8);
    setUint32(0x45564157);
    setUint32(0x20746d66);
    setUint32(16);
    setUint16(1);
    setUint16(numOfChan);
    setUint32(abuffer.sampleRate);
    setUint32(abuffer.sampleRate * 2 * numOfChan);
    setUint16(numOfChan * 2);
    setUint16(16);
    setUint32(0x61746164);
    setUint32(length - pos - 4);

    for (let i = 0; i < abuffer.numberOfChannels; i++)
        channels.push(abuffer.getChannelData(i));

    while (pos < length) {
        for (let i = 0; i < numOfChan; i++) {
            sample = Math.max(-1, Math.min(1, channels[i][offset]));
            sample = (0.5 + sample < 0 ? sample * 32768 : sample * 32767) | 0;
            view.setInt16(pos, sample, true);
            pos += 2;
        }
        offset++;
    }

    return buffer;

    function setUint16(data) {
        view.setUint16(pos, data, true);
        pos += 2;
    }

    function setUint32(data) {
        view.setUint32(pos, data, true);
        pos += 4;
    }
}

function applyForwardPlaybackRate(targetRate, useSmoothing = false) {
    const absTarget = Math.abs(targetRate);

    if (absTarget < FORWARD_PAUSE_THRESHOLD) {
        if (!htmlAudioElement.paused) {
            pauseTime = htmlAudioElement.currentTime;
            htmlAudioElement.pause();
        }
        return;
    }

    const desiredRate = Math.max(MIN_AUDIBLE_FORWARD_RATE, absTarget);

    if (htmlAudioElement.paused) {
        htmlAudioElement.play().catch((err) => {
            console.warn("Forward playback interrupted:", err);
        });
    }

    if (useSmoothing) {
        const currentRate = htmlAudioElement.playbackRate || desiredRate;
        const newRate = currentRate + (desiredRate - currentRate) * 0.3;
        htmlAudioElement.playbackRate = newRate;
    } else {
        htmlAudioElement.playbackRate = desiredRate;
    }
}

function handleSpeedChange() {
    const oldDirection = Math.sign(prevNavigationSpeed);
    const newDirection = Math.sign(filteredSpeed);
    const oldSpeed = Math.abs(prevNavigationSpeed);
    const newSpeed = Math.abs(filteredSpeed);
    const speedDifference = Math.abs(oldSpeed - newSpeed);

    // Handle direction changes with smooth transitions
    if (oldDirection !== newDirection && isPlaying) {
        console.log(
            "DIRECTION CHANGE:",
            oldDirection > 0
                ? "forward"
                : oldDirection < 0
                ? "reverse"
                : "stopped",
            "→",
            newDirection > 0
                ? "forward"
                : newDirection < 0
                ? "reverse"
                : "stopped"
        );

        if (currentState === STATE.TRANSITIONING) {
            // We're already handling the transition in the filtering pipeline
            // Just update the HTML audio element if needed
            if (newDirection > 0) {
                applyForwardPlaybackRate(newSpeed);
            }
        } else {
            // Direction changed - CRITICAL FIX: Don't stop playback!
            // Just transition smoothly by starting the new direction
            if (oldDirection < 0 && newDirection > 0) {
                // Transitioning from reverse to forward
                console.log(
                    "TRANSITION: Reverse → Forward, starting forward playback"
                );
                const currentPosition = parseFloat(seekBar.value);
                pauseTime = currentPosition;

                // Stop any queued reverse chunks immediately
                parkReversePlayback("reverse to forward transition");

                // Start forward playback immediately without stopping
                setPlaybackState(STATE.STARTING_FORWARD);
                playForwardNormal(pauseTime);
            } else if (oldDirection > 0 && newDirection < 0) {
                // Transitioning from forward to reverse
                console.log(
                    "TRANSITION: Forward → Reverse, starting reverse playback"
                );
                const currentPosition = htmlAudioElement.currentTime;
                pauseTime = currentPosition;

                // Pause HTML audio element
                htmlAudioElement.pause();

                // Start reverse playback immediately
                setPlaybackState(STATE.STARTING_REVERSE);
                playReverseChunk(pauseTime);
            } else if (newDirection === 0) {
                // Transitioning to stopped state
                if (oldDirection < 0) {
                    parkReversePlayback("reverse gesture stopped");
                    pauseTime = parseFloat(seekBar.value);
                } else if (oldDirection > 0) {
                    // Remember position from HTML audio
                    pauseTime = htmlAudioElement.currentTime;
                    applyForwardPlaybackRate(0);
                }
            }
        }
    } else if (filteredSpeed > 0 && isPlaying) {
        // Continue forward playback
        const targetRate = Math.abs(filteredSpeed);
        applyForwardPlaybackRate(targetRate, speedDifference > 0.5);
    } else if (filteredSpeed < 0 && isPlaying) {
        console.log(
            "REVERSE ACTIVE: Filtered speed",
            filteredSpeed.toFixed(2),
            "state:",
            Object.keys(STATE).find((key) => STATE[key] === currentState)
        );

        // If we're not already in reverse playback, start it immediately
        if (
            currentState !== STATE.PLAYING_REVERSE &&
            currentState !== STATE.STARTING_REVERSE
        ) {
            console.log("REVERSE START: Initiating reverse playback");
            const currentPosition = htmlAudioElement.currentTime || pauseTime;
            pauseTime = currentPosition;
            htmlAudioElement.pause();
            setPlaybackState(STATE.STARTING_REVERSE);
            playReverseChunk(pauseTime);
        }
        // Otherwise, the speed change will be picked up in the next chunk scheduling
    }

    prevNavigationSpeed = filteredSpeed;
}

function startPlayback() {
    if (!audioBuffer) return;

    if (audioContext.state === "suspended") {
        audioContext.resume();
    }

    // REMOVED: Don't force speed to 1x when hand is not moving
    // Let the hand gesture control the speed naturally
    // If speed is 0, audio will pause (as expected)

    isPlaying = true;
    playBtn.style.display = "none";
    pauseBtn.style.display = "inline-block";

    // Set manual mode when user explicitly presses play
    console.log("MANUAL MODE: Activated by Play button");
    manualModeActive = true;
    updateControlModeDisplay();

    prevNavigationSpeed = filteredSpeed;
    setPlaybackState(
        filteredSpeed < 0 ? STATE.STARTING_REVERSE : STATE.STARTING_FORWARD
    );

    if (filteredSpeed < 0) {
        playReverseChunk(pauseTime);
    } else {
        playForwardNormal(pauseTime);
    }
}

function playForwardNormal(startPosition) {
    htmlAudioElement.currentTime = startPosition;
    pauseTime = startPosition;
    const initialRate =
        Math.abs(filteredSpeed) < FORWARD_PAUSE_THRESHOLD
            ? 1
            : Math.abs(filteredSpeed);
    applyForwardPlaybackRate(initialRate, false);
    setPlaybackState(STATE.PLAYING_FORWARD);

    updateForwardPlaybackDisplay();
}

function updateForwardPlaybackDisplay() {
    if (animationFrame) {
        clearTimeout(animationFrame);
        animationFrame = null;
    }
    const updateInterval = 50;
    const update = () => {
        if (!isPlaying || filteredSpeed < 0) return;

        const currentPos = htmlAudioElement.currentTime;
        seekBar.value = currentPos;
        currentTimeDisplay.textContent = formatTime(currentPos);
        pauseTime = currentPos;

        if (currentPos < audioBuffer.duration) {
            animationFrame = setTimeout(update, updateInterval);
        }
    };

    update();
}

function playReverseChunk(chunkEnd) {
    if (!audioBuffer || !isPlaying) return;

    console.log(
        "REVERSE PLAYBACK: Starting chunk at position",
        chunkEnd.toFixed(2)
    );
    console.log(
        "REVERSE PLAYBACK: Current filtered speed",
        filteredSpeed.toFixed(2)
    );

    const {
        segmentDuration,
        segmentStep,
        maxActiveSources,
        fadeDuration,
        minReverseSpeed,
    } = params.navigation;

    // Speed factor for calculations
    const speedFactor = Math.abs(filteredSpeed);

    // CRITICAL FIX: Don't play chunks if speed is too low (prevents division by near-zero)
    // This prevents huge delays and chunk queuing when speed is effectively zero
    if (speedFactor < minReverseSpeed) {
        console.log(
            "REVERSE PLAYBACK: Speed too low (",
            speedFactor.toFixed(2),
            "), pausing chunk scheduling"
        );
        // Park reverse playback instead of fully pausing the session
        parkReversePlayback("speed below minimum threshold");
        return;
    }

    // Use fixed segment duration for consistent audio quality
    // Don't adapt segment size - keep chunks a consistent length
    const chunkStart = Math.max(0, chunkEnd - segmentDuration);
    const chunkDuration = chunkEnd - chunkStart;

    // Calculate overlap for smooth crossfading
    const overlapSeconds = Math.max(segmentDuration - segmentStep, 0);
    const effectiveFade = Math.min(
        fadeDuration,
        overlapSeconds / 2,
        chunkDuration / 2
    );

    if (chunkDuration <= 0 || chunkEnd <= 0) {
        stopPlayback();
        pauseTime = 0;
        playBtn.style.display = "inline-block";
        pauseBtn.style.display = "none";
        return;
    }

    // Preload next segment if we're in a stable reverse playback state
    if (
        currentState === STATE.PLAYING_REVERSE &&
        activeSources.size < maxActiveSources - 1
    ) {
        const nextChunkEnd = Math.max(0, chunkStart - segmentStep * 0.5);
        if (nextChunkEnd > 0) {
            // Schedule preloading of the next chunk
            setTimeout(() => {
                if (isPlaying && filteredSpeed < 0) {
                    preloadReverseChunk(nextChunkEnd);
                }
            }, effectiveFade * 1000);
        }
    }

    const startSample = Math.floor(chunkStart * audioBuffer.sampleRate);
    const endSample = Math.floor(chunkEnd * audioBuffer.sampleRate);
    const lengthSamples = Math.max(1, endSample - startSample);

    const chunkBuffer = audioContext.createBuffer(
        audioBuffer.numberOfChannels,
        lengthSamples,
        audioBuffer.sampleRate
    );

    for (let channel = 0; channel < audioBuffer.numberOfChannels; channel++) {
        const originalData = audioBuffer.getChannelData(channel);
        const chunkData = chunkBuffer.getChannelData(channel);

        const copyLength = Math.min(
            lengthSamples,
            originalData.length - startSample
        );
        // Copy audio data in FORWARD direction (not reversed)
        for (let i = 0; i < copyLength; i++) {
            chunkData[i] = originalData[startSample + i];
        }

        console.log(
            "REVERSE PLAYBACK: Created chunk from",
            chunkStart.toFixed(2),
            "to",
            chunkEnd.toFixed(2),
            "with",
            copyLength,
            "samples"
        );

        const fadeSamples = Math.min(
            Math.floor(effectiveFade * audioBuffer.sampleRate),
            copyLength
        );
        if (fadeSamples > 1) {
            for (let i = 0; i < fadeSamples; i++) {
                const fadeProgress = (i + 1) / fadeSamples;
                const fadeInGain = Math.sin(fadeProgress * (Math.PI / 2));
                chunkData[i] *= fadeInGain;
                const fadeOutIndex = copyLength - 1 - i;
                if (fadeOutIndex >= 0 && fadeOutIndex < copyLength) {
                    const fadeOutProgress = (i + 1) / fadeSamples;
                    const fadeOutGain = Math.sin(
                        (1 - fadeOutProgress) * (Math.PI / 2)
                    );
                    chunkData[fadeOutIndex] *= Math.max(fadeOutGain, 0);
                }
            }
        }
    }

    const source = audioContext.createBufferSource();
    source.buffer = chunkBuffer;

    // CRITICAL FIX: Always play chunks at normal speed (1x) for natural sound
    // We control rewind speed through scheduling interval and step size, not playback rate
    const playbackRate = 1.0;
    source.playbackRate.value = playbackRate;

    console.log(
        "REVERSE PLAYBACK: Playing chunk at normal speed 1.0x (rewind speed:",
        filteredSpeed.toFixed(2),
        ")"
    );
    source.connect(audioContext.destination);

    currentSource = source;
    startTime = audioContext.currentTime;
    pauseTime = chunkStart;
    if (currentState !== STATE.TRANSITIONING) {
        setPlaybackState(STATE.PLAYING_REVERSE);
    }

    // Enforce limit BEFORE adding new chunk to prevent exceeding max
    enforceMaxActiveSources(maxActiveSources - 1);

    source.onended = () => {
        activeSources.delete(source);
        console.log("CHUNK ENDED: Active sources now:", activeSources.size);
    };
    activeSources.add(source);
    console.log(
        "CHUNK STARTED: Active sources now:",
        activeSources.size,
        "/ max:",
        maxActiveSources
    );

    source.start(0);

    updateChunkTimeDisplay(chunkStart, chunkEnd);

    // REWIND SPEED CONTROL STRATEGY:
    // - Chunks always play at 1x speed for natural sound
    // - Rewind speed is controlled by:
    //   1. How far back we jump (effectiveStep)
    //   2. How quickly we schedule the next chunk (effectiveInterval)
    //
    // For smooth rewinding:
    // - At 1x rewind: jump back by segmentStep, schedule at segmentDuration - overlap
    // - At 2x rewind: jump back 2x as far, schedule 2x faster
    // - At 0.5x rewind: jump back 0.5x as far, schedule 2x slower

    // speedFactor already defined above (line 1131)

    // How far back to jump in the timeline
    // At higher speeds, we jump further back
    let effectiveStep = segmentStep * speedFactor;

    // OPTIMIZED SCHEDULING FOR SMOOTH REWIND
    //
    // Key insight: We want continuous overlapping audio chunks
    // The interval between chunks should create smooth overlap while maintaining rewind speed
    //
    // Formula: interval = step / speed
    // This ensures the rewind rate matches the desired speed
    //
    // With optimized params: segmentDuration=1.5s, segmentStep=2.5s
    // At 1x rewind: interval = 2.5/1.0 = 2.5s
    //   → Every 2.5s, play 1.5s chunk from 2.5s earlier = minimal overlap, responsive
    // At 2x rewind: interval = 2.5/2.0 = 1.25s
    //   → Every 1.25s, play 1.5s chunk from 5s earlier = fast rewind
    // At 0.5x rewind: interval = 2.5/0.5 = 5.0s
    //   → Every 5s, play 1.5s chunk from 1.25s earlier = slow rewind

    const baseInterval = segmentStep / Math.max(0.1, speedFactor);

    // Reduce overlap time for faster response
    // We want chunks to overlap but not delay the next chunk too much
    // REDUCED overlap factor from 0.3 to 0.15 to minimize chunk frequency
    const overlapDuration = Math.min(effectiveFade * 1.5, baseInterval * 0.15);

    // CRITICAL: Set minimum interval to prevent chunk spam and lag
    // At high speeds, we need to limit how fast we create chunks
    let effectiveInterval = Math.max(0.2, baseInterval - overlapDuration);

    // Prevent long gaps between chunks by clamping the interval to the chunk length
    const continuousInterval = Math.max(
        0.05,
        chunkDuration - Math.max(0.05, effectiveFade * 0.5)
    );
    if (effectiveInterval > continuousInterval && effectiveInterval > 0) {
        const intervalRatio = continuousInterval / effectiveInterval;
        effectiveInterval = continuousInterval;
        // Scale the step to preserve the requested rewind rate
        effectiveStep *= intervalRatio;
        console.log(
            "REVERSE SCHEDULING: Clamped interval to",
            continuousInterval.toFixed(2),
            "s to avoid audio gaps"
        );
    }

    console.log(
        "REVERSE SCHEDULING:",
        "\n  Chunk duration:",
        chunkDuration.toFixed(2),
        "s",
        "\n  Rewind speed:",
        speedFactor.toFixed(2),
        "x",
        "\n  Step back:",
        effectiveStep.toFixed(2),
        "s",
        "\n  Base interval:",
        baseInterval.toFixed(2),
        "s",
        "\n  Overlap:",
        overlapDuration.toFixed(2),
        "s",
        "\n  Effective interval:",
        effectiveInterval.toFixed(2),
        "s",
        "\n  Expected rewind rate:",
        (effectiveStep / (effectiveInterval + overlapDuration)).toFixed(2),
        "x"
    );

    // Schedule next chunk with improved timing
    scheduleTimeout = setTimeout(() => {
        scheduleTimeout = null;

        // Only proceed if we're still in reverse playback with sufficient speed
        if (!isPlaying || filteredSpeed >= 0) {
            parkReversePlayback("playback state changed before scheduling next reverse chunk");
            return;
        }

        // Check if speed is still above minimum threshold
        const currentSpeedFactor = Math.abs(filteredSpeed);
        if (currentSpeedFactor < minReverseSpeed) {
            console.log(
                "REVERSE SCHEDULING: Speed dropped below minimum, stopping chunk scheduling"
            );
            parkReversePlayback("speed dropped below threshold during scheduling");
            return;
        }

        const nextPosition = Math.max(0, chunkEnd - effectiveStep);
        if (nextPosition <= 0) {
            stopPlayback();
            pauseTime = 0;
            seekBar.value = 0;
            currentTimeDisplay.textContent = formatTime(0);
            return;
        }
        playReverseChunk(nextPosition);
    }, effectiveInterval * 1000);
}

// Preload a reverse chunk without playing it
function preloadReverseChunk(chunkEnd) {
    if (!audioBuffer || !isPlaying) return;

    const { segmentDuration, maxActiveSources } = params.navigation;

    // Don't preload if we already have too many active sources
    if (activeSources.size >= maxActiveSources - 1) return;

    const chunkStart = Math.max(0, chunkEnd - segmentDuration);
    const chunkDuration = chunkEnd - chunkStart;

    if (chunkDuration <= 0 || chunkEnd <= 0) return;

    const startSample = Math.floor(chunkStart * audioBuffer.sampleRate);
    const endSample = Math.floor(chunkEnd * audioBuffer.sampleRate);
    const lengthSamples = Math.max(1, endSample - startSample);

    // Create buffer in the background
    setTimeout(() => {
        if (!isPlaying || filteredSpeed >= 0) return;

        const chunkBuffer = audioContext.createBuffer(
            audioBuffer.numberOfChannels,
            lengthSamples,
            audioBuffer.sampleRate
        );

        for (
            let channel = 0;
            channel < audioBuffer.numberOfChannels;
            channel++
        ) {
            const originalData = audioBuffer.getChannelData(channel);
            const chunkData = chunkBuffer.getChannelData(channel);

            const copyLength = Math.min(
                lengthSamples,
                originalData.length - startSample
            );
            // Copy audio data in FORWARD direction (not reversed)
            for (let i = 0; i < copyLength; i++) {
                chunkData[i] = originalData[startSample + i];
            }
        }

        // Store the preloaded buffer in a cache that could be used later
        // This is just a placeholder - a full implementation would use this buffer
        console.log("Preloaded chunk from", chunkStart, "to", chunkEnd);
    }, 0);
}

function updateChunkTimeDisplay(chunkStart, chunkEnd) {
    if (animationFrame) {
        clearTimeout(animationFrame);
        animationFrame = null;
    }
    const updateInterval = 50;
    const update = () => {
        if (!isPlaying) return;

        // For rewind, we move backward through the timeline
        // The audio plays forward, but we're playing earlier chunks
        // CRITICAL FIX: Chunks play at 1x speed (not at filteredSpeed), so elapsed time
        // in the audio equals elapsed real time. Don't multiply by speed.
        const elapsed = audioContext.currentTime - startTime;
        // Display position moves forward through the current chunk
        const currentPos = clamp(chunkStart + elapsed, 0, chunkEnd);

        seekBar.value = currentPos;
        currentTimeDisplay.textContent = formatTime(currentPos);

        if (currentPos > chunkStart && currentPos < chunkEnd) {
            animationFrame = setTimeout(update, updateInterval);
        }
    };

    update();
}

function pausePlayback() {
    if (filteredSpeed > 0 && htmlAudioElement.currentTime > 0) {
        pauseTime = htmlAudioElement.currentTime;
    } else {
        pauseTime = parseFloat(seekBar.value);
    }

    // Set manual mode when user explicitly presses pause
    console.log("MANUAL MODE: Activated by Pause button");
    manualModeActive = true;
    updateControlModeDisplay();

    stopPlayback();
    playBtn.style.display = "inline-block";
    pauseBtn.style.display = "none";
}

function stopPlayback() {
    isPlaying = false;

    htmlAudioElement.pause();

    activeSources.forEach((source) => {
        try {
            source.stop();
        } catch (e) {}
    });
    activeSources.clear();
    currentSource = null;

    if (animationFrame) {
        clearTimeout(animationFrame);
        animationFrame = null;
    }

    if (scheduleTimeout) {
        clearTimeout(scheduleTimeout);
        scheduleTimeout = null;
    }

    setPlaybackState(STATE.IDLE);
}

function formatTime(time) {
    const mins = Math.floor(time / 60);
    const secs = Math.floor(time % 60);
    return `${mins}:${secs.toString().padStart(2, "0")}`;
}

function clamp(value, min, max) {
    return Math.min(Math.max(value, min), max);
}

function enforceMaxActiveSources(limit) {
    // Stop oldest chunks when we exceed the limit to prevent performance issues
    // This is critical - without stopping, chunks accumulate and cause massive lag
    while (activeSources.size > limit) {
        const oldest = activeSources.values().next().value;
        if (!oldest) break;

        activeSources.delete(oldest);

        // Stop the chunk gracefully
        try {
            // Create a quick fade out to avoid clicks (50ms)
            const gainNode = audioContext.createGain();
            gainNode.gain.setValueAtTime(1, audioContext.currentTime);
            gainNode.gain.linearRampToValueAtTime(
                0,
                audioContext.currentTime + 0.05
            );

            // Note: We can't reconnect an already-connected source through a gain node
            // So we just stop it. The overlap from newer chunks will mask any artifacts.
            oldest.stop(audioContext.currentTime + 0.05);
        } catch (e) {
            // Source may have already ended
        }
    }
}

function clearReverseScheduleTimer() {
    if (scheduleTimeout) {
        clearTimeout(scheduleTimeout);
        scheduleTimeout = null;
    }
}

function parkReversePlayback(reason = "gesture_idle") {
    console.log("REVERSE PLAYBACK: Parking reverse playback -", reason);

    clearReverseScheduleTimer();

    if (animationFrame) {
        clearTimeout(animationFrame);
        animationFrame = null;
    }

    currentSource = null;

    if (activeSources.size === 0) {
        if (
            currentState === STATE.PLAYING_REVERSE ||
            currentState === STATE.STARTING_REVERSE ||
            currentState === STATE.TRANSITIONING
        ) {
            setPlaybackState(STATE.STOPPING);
        }
        return;
    }

    const stopTime =
        audioContext && typeof audioContext.currentTime === "number"
            ? audioContext.currentTime + 0.05
            : 0;

    activeSources.forEach((source) => {
        try {
            source.stop(stopTime);
        } catch (e) {}
    });
    activeSources.clear();

    if (
        currentState === STATE.PLAYING_REVERSE ||
        currentState === STATE.STARTING_REVERSE ||
        currentState === STATE.TRANSITIONING
    ) {
        setPlaybackState(STATE.STOPPING);
    }
}

// ============================================
// EVENT LISTENERS
// ============================================
playBtn.addEventListener("click", () => {
    // When Play button is clicked, set default speed to 1x if hand is not moving
    if (Math.abs(filteredSpeed) < 0.01) {
        navigationSpeed = 1;
        filteredSpeed = 1;
        speedValue.textContent = navigationSpeed.toFixed(2) + "x";
        filteredSpeedValue.textContent = filteredSpeed.toFixed(2) + "x";
    }
    startPlayback();
});
pauseBtn.addEventListener("click", pausePlayback);
resetBtn.addEventListener("click", () => {
    console.log("RESET BUTTON: Stopping playback and resetting position");
    stopPlayback();
    pauseTime = 0;
    seekBar.value = 0;
    currentTimeDisplay.textContent = formatTime(0);
    playBtn.style.display = "inline-block";
    pauseBtn.style.display = "none";
    // Reset manual mode when user resets playback
    manualModeActive = false;
    updateControlModeDisplay();
});

// Handle timeline jumps gracefully
function handleTimelineJump(newPosition, oldPosition) {
    // Calculate the jump distance
    const jumpDistance = Math.abs(newPosition - oldPosition);
    const jumpDirection = Math.sign(newPosition - oldPosition);

    // For small jumps, we can crossfade
    if (jumpDistance < 3) {
        if (filteredSpeed > 0) {
            // For forward playback, just set the new position
            htmlAudioElement.currentTime = newPosition;
        } else {
            // For reverse playback, restart with the new position
            stopPlayback();
            pauseTime = newPosition;
            startPlayback();
        }
    } else {
        // For larger jumps, we need to stop and restart
        // But we can add a visual indication of the jump
        const jumpIndicator = document.createElement("div");
        jumpIndicator.style.position = "absolute";
        jumpIndicator.style.top = "50%";
        jumpIndicator.style.left = "50%";
        jumpIndicator.style.transform = "translate(-50%, -50%)";
        jumpIndicator.style.background = "rgba(255, 255, 255, 0.3)";
        jumpIndicator.style.borderRadius = "50%";
        jumpIndicator.style.padding = "20px";
        jumpIndicator.style.zIndex = "1000";
        jumpIndicator.innerHTML = jumpDirection > 0 ? "⏩" : "⏪";
        jumpIndicator.style.fontSize = "2rem";
        jumpIndicator.style.animation = "fadeOut 0.5s forwards";

        // Add a style for the animation if it doesn't exist
        if (!document.getElementById("jumpAnimationStyle")) {
            const style = document.createElement("style");
            style.id = "jumpAnimationStyle";
            style.textContent = `
                @keyframes fadeOut {
                    from { opacity: 1; transform: translate(-50%, -50%) scale(1); }
                    to { opacity: 0; transform: translate(-50%, -50%) scale(1.5); }
                }
            `;
            document.head.appendChild(style);
        }

        document.body.appendChild(jumpIndicator);
        setTimeout(() => {
            document.body.removeChild(jumpIndicator);
        }, 500);

        // Stop and restart playback at the new position
        stopPlayback();
        pauseTime = newPosition;
        startPlayback();
    }
}

seekBar.addEventListener("input", (e) => {
    const oldPosition = pauseTime;
    pauseTime = parseFloat(e.target.value);
    currentTimeDisplay.textContent = formatTime(pauseTime);

    // Set manual mode when user manually seeks
    if (isPlaying) {
        console.log("MANUAL MODE: Activated by seek bar while playing");
        manualModeActive = true;
        updateControlModeDisplay();
        handleTimelineJump(pauseTime, oldPosition);
    }
});

alphaSlider.addEventListener("input", (e) => {
    // Update the base filter alpha
    filterAlpha = parseFloat(e.target.value);

    // Also update the adaptive filter parameters
    const ratio = (filterAlpha - 0.001) / (0.1 - 0.001); // Normalize to 0-1 range

    // Scale the adaptive filter parameters proportionally
    params.filter.minAdaptiveAlpha = 0.01 * ratio;
    params.filter.maxAdaptiveAlpha = 0.05 * ratio;

    // Update the current adaptive alpha
    adaptiveFilterAlpha =
        params.filter.minAdaptiveAlpha +
        (params.filter.maxAdaptiveAlpha - params.filter.minAdaptiveAlpha) *
            speedConfidence;
});

segmentDurationInput.addEventListener("change", (e) => {
    params.navigation.segmentDuration = parseFloat(e.target.value);
});

segmentStepInput.addEventListener("change", (e) => {
    params.navigation.segmentStep = parseFloat(e.target.value);
});

segmentIntervalInput.addEventListener("change", (e) => {
    params.navigation.segmentIntervalMs = parseFloat(e.target.value);
});

fadeDurationInput.addEventListener("change", (e) => {
    params.navigation.fadeDuration = parseFloat(e.target.value);
});

// ============================================
// START APPLICATION
// ============================================
window.addEventListener("load", () => {
    setTimeout(() => {
        initializeHands();
    }, 1000);
});
