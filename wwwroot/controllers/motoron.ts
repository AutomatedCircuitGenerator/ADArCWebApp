import {Controller} from "@controllers/controller";
import {I2CController} from "@lib/i2c-bus";
import {PinState} from "@lib/avr8js";
import {AVRRunner} from "@lib/execute";

// Simulation of the Pololu Motoron M3S256 triple motor controller shield.
// It understands the I2C protocol used by Pololu's "Motoron" Arduino library:
// one command per I2C write, an optional 7-bit CRC byte at the end of each
// command, and responses read back with a separate I2C read.
// Protocol reference: https://www.pololu.com/docs/0J84

const MOTORON_ADDRESS = 16; // factory default I2C address (0x10)
const MOTOR_COUNT = 3;
const MAX_SPEED = 800;
const UPDATE_PERIOD_MS = 10; // acceleration limits are applied once per 10 ms
const MIN_VIN = 4.5; // below this the shield reports "No power"

const CMD = {
    GET_FIRMWARE_VERSION: 0x87,
    SET_PROTOCOL_OPTIONS: 0x8B,
    READ_EEPROM: 0x93,
    WRITE_EEPROM: 0x95,
    REINITIALIZE: 0x96,
    RESET: 0x99,
    GET_VARIABLES: 0x9A,
    SET_VARIABLE: 0x9C,
    COAST_NOW: 0xA5,
    CLEAR_MOTOR_FAULT: 0xA6,
    CLEAR_LATCHED_STATUS_FLAGS: 0xA9,
    SET_LATCHED_STATUS_FLAGS: 0xAC,
    SET_BRAKING: 0xB1,
    SET_BRAKING_NOW: 0xB2,
    SET_SPEED: 0xD1,
    SET_SPEED_NOW: 0xD2,
    SET_BUFFERED_SPEED: 0xD4,
    SET_ALL_SPEEDS: 0xE1,
    SET_ALL_SPEEDS_NOW: 0xE2,
    SET_ALL_BUFFERED_SPEEDS: 0xE4,
    SET_ALL_SPEEDS_USING_BUFFERS: 0xF0,
    SET_ALL_SPEEDS_NOW_USING_BUFFERS: 0xF3,
    RESET_COMMAND_TIMEOUT: 0xF5,
} as const;

// Number of data bytes after the command byte (not counting the CRC byte).
// The "set all speeds" commands are handled separately because their length
// depends on how many motors the sketch passes.
const DATA_LENGTH: Record<number, number> = {
    [CMD.GET_FIRMWARE_VERSION]: 0,
    [CMD.SET_PROTOCOL_OPTIONS]: 2,
    [CMD.READ_EEPROM]: 2,
    [CMD.WRITE_EEPROM]: 6,
    [CMD.REINITIALIZE]: 0,
    [CMD.RESET]: 0,
    [CMD.GET_VARIABLES]: 3,
    [CMD.SET_VARIABLE]: 4,
    [CMD.COAST_NOW]: 0,
    [CMD.CLEAR_MOTOR_FAULT]: 1,
    [CMD.CLEAR_LATCHED_STATUS_FLAGS]: 2,
    [CMD.SET_LATCHED_STATUS_FLAGS]: 2,
    [CMD.SET_BRAKING]: 3,
    [CMD.SET_BRAKING_NOW]: 3,
    [CMD.SET_SPEED]: 3,
    [CMD.SET_SPEED_NOW]: 3,
    [CMD.SET_BUFFERED_SPEED]: 3,
    [CMD.SET_ALL_SPEEDS_USING_BUFFERS]: 0,
    [CMD.SET_ALL_SPEEDS_NOW_USING_BUFFERS]: 0,
    [CMD.RESET_COMMAND_TIMEOUT]: 0,
};

const ALL_SPEEDS_COMMANDS: number[] = [CMD.SET_ALL_SPEEDS, CMD.SET_ALL_SPEEDS_NOW, CMD.SET_ALL_BUFFERED_SPEEDS];

// Commands that count as "motor control" and reset the command timeout.
const MOTOR_CONTROL_COMMANDS: number[] = [
    CMD.COAST_NOW, CMD.SET_BRAKING, CMD.SET_BRAKING_NOW, CMD.SET_SPEED, CMD.SET_SPEED_NOW,
    CMD.SET_ALL_SPEEDS, CMD.SET_ALL_SPEEDS_NOW, CMD.SET_ALL_SPEEDS_USING_BUFFERS,
    CMD.SET_ALL_SPEEDS_NOW_USING_BUFFERS, CMD.RESET_COMMAND_TIMEOUT,
];

const PROTOCOL_OPTION_CRC_FOR_COMMANDS = 0;
const PROTOCOL_OPTION_CRC_FOR_RESPONSES = 1;
const PROTOCOL_OPTION_I2C_GENERAL_CALL = 2;
const DEFAULT_PROTOCOL_OPTIONS =
    (1 << PROTOCOL_OPTION_I2C_GENERAL_CALL) |
    (1 << PROTOCOL_OPTION_CRC_FOR_COMMANDS) |
    (1 << PROTOCOL_OPTION_CRC_FOR_RESPONSES);

const FLAG = {
    PROTOCOL_ERROR: 0,
    CRC_ERROR: 1,
    COMMAND_TIMEOUT_LATCHED: 2,
    NO_POWER_LATCHED: 4,
    RESET: 9,
    COMMAND_TIMEOUT: 10,
    NO_POWER: 12,
    ERROR_ACTIVE: 13,
    MOTOR_OUTPUT_ENABLED: 14,
    MOTOR_DRIVING: 15,
} as const;
const LATCHED_FLAGS_MASK = 0x03FF;
const DEFAULT_ERROR_MASK = (1 << FLAG.COMMAND_TIMEOUT) | (1 << FLAG.RESET);
const DEFAULT_COMMAND_TIMEOUT = 375; // in units of 4 ms = 1500 ms

// General variable offsets (motor 0)
const VAR_PROTOCOL_OPTIONS = 0;
const VAR_STATUS_FLAGS = 1;
const VAR_VIN_VOLTAGE = 3;
const VAR_COMMAND_TIMEOUT = 5;
const VAR_ERROR_RESPONSE = 7;
const VAR_ERROR_MASK = 8;
const VAR_JUMPER_STATE = 10;

// Per-motor variable offsets
const MVAR_PWM_MODE = 1;
const MVAR_TARGET_SPEED = 2;
const MVAR_TARGET_BRAKE_AMOUNT = 4;
const MVAR_CURRENT_SPEED = 6;
const MVAR_BUFFERED_SPEED = 8;
const MVAR_MAX_ACCEL_FORWARD = 10;
const MVAR_MAX_ACCEL_REVERSE = 12;
const MVAR_MAX_DECEL_FORWARD = 14;
const MVAR_MAX_DECEL_REVERSE = 16;

interface MotorState {
    targetSpeed: number;
    currentSpeed: number;
    bufferedSpeed: number;
    brakeAmount: number;
    pwmMode: number;
    maxAccelForward: number;
    maxAccelReverse: number;
    maxDecelForward: number;
    maxDecelReverse: number;
    angle: number; // used only for the spinning animation
}

/** 7-bit CRC used by the Motoron (same algorithm as the library's calculateCrc). */
export function motoronCrc(bytes: number[]): number {
    let crc = 0;
    for (const b of bytes) {
        crc ^= b;
        for (let i = 0; i < 8; i++) {
            if (crc & 1) crc ^= 0x91;
            crc >>= 1;
        }
    }
    return crc;
}

/** Decodes a 14-bit value sent as two 7-bit bytes, as a signed speed. */
function decodeSpeed(low: number, high: number): number {
    let value = (low & 0x7F) | ((high & 0x7F) << 7);
    if (value & 0x2000) value -= 0x4000; // sign-extend 14-bit value
    return Math.max(-MAX_SPEED, Math.min(MAX_SPEED, value));
}

function decode14(low: number, high: number): number {
    return (low & 0x7F) | ((high & 0x7F) << 7);
}

export class MotoronM3S256 extends Controller implements I2CController {
    private vin = 12;
    private running = false;

    private protocolOptions = DEFAULT_PROTOCOL_OPTIONS;
    private latchedFlags = 0;
    private errorMask = DEFAULT_ERROR_MASK;
    private errorResponse = 0;
    private commandTimeout = DEFAULT_COMMAND_TIMEOUT;
    private commandTimedOut = false;
    private lastMotorCommandMs = 0;
    private lastUpdateMs = 0;
    private motors: MotorState[] = [];

    private writeBuffer: number[] = [];
    private responseBuffer: number[] = [];
    private responseIndex = 0;
    private isWriting = false;
    private animationFrameId: number | null = null;

    setup(): void {
        this.pins.sda[0].twi.registerController(MOTORON_ADDRESS, this);
        this.running = true;
        this.powerOnReset();
        this.updateErrPin();
        this.render();
        this.scheduleRender();
    }

    cleanup(): void {
        this.running = false;
        if (this.animationFrameId !== null) {
            cancelAnimationFrame(this.animationFrameId);
            this.animationFrameId = null;
        }
        for (const m of this.motors) {
            m.currentSpeed = 0;
            m.targetSpeed = 0;
        }
        this.render(true);
    }

    override update(state: Record<string, any>) {
        if (typeof state.vin === "number" && Number.isFinite(state.vin)) {
            this.vin = Math.max(0, Math.min(48, state.vin));
        }
        if (this.running) {
            this.advance();
            this.render();
        } else {
            this.render(true);
        }
    }

    // ---------------- I2C ----------------

    i2cConnect(addr: number, write: boolean): boolean {
        if (addr !== MOTORON_ADDRESS) return false;
        this.isWriting = write;
        if (write) {
            this.writeBuffer = [];
        } else {
            this.responseIndex = 0;
        }
        return true;
    }

    i2cWriteByte(value: number): boolean {
        this.writeBuffer.push(value & 0xFF);
        return true;
    }

    i2cReadByte(acked: boolean): number {
        if (this.responseIndex >= this.responseBuffer.length) return 0xFF;
        return this.responseBuffer[this.responseIndex++];
    }

    i2cDisconnect(): void {
        // The library sends exactly one command per I2C write transaction,
        // so the whole command is known once the transaction ends.
        if (this.isWriting && this.writeBuffer.length > 0) {
            this.handleCommand(this.writeBuffer);
        }
        this.writeBuffer = [];
        this.isWriting = false;
    }

    private handleCommand(bytes: number[]) {
        this.advance();
        const cmd = bytes[0];

        let dataLength: number;
        if (ALL_SPEEDS_COMMANDS.includes(cmd)) {
            // 2 data bytes per motor; an odd remainder means a CRC byte is present.
            dataLength = (bytes.length - 1) % 2 === 0 ? bytes.length - 1 : bytes.length - 2;
        } else if (cmd in DATA_LENGTH) {
            dataLength = DATA_LENGTH[cmd];
        } else {
            this.setFlag(FLAG.PROTOCOL_ERROR);
            return;
        }

        const hasCrc = bytes.length === dataLength + 2;
        if (!hasCrc && bytes.length !== dataLength + 1) {
            this.setFlag(FLAG.PROTOCOL_ERROR);
            return;
        }

        // Reinitialize, reset and set-protocol-options are always sent with a CRC by the library.
        const crcRequired = this.option(PROTOCOL_OPTION_CRC_FOR_COMMANDS);
        if (hasCrc) {
            if (motoronCrc(bytes.slice(0, -1)) !== bytes[bytes.length - 1]) {
                this.setFlag(FLAG.CRC_ERROR);
                return;
            }
        } else if (crcRequired) {
            this.setFlag(FLAG.CRC_ERROR);
            return;
        }

        const data = bytes.slice(1, 1 + dataLength);
        if (data.some(b => b & 0x80)) {
            this.setFlag(FLAG.PROTOCOL_ERROR);
            return;
        }

        if (MOTOR_CONTROL_COMMANDS.includes(cmd)) {
            this.lastMotorCommandMs = this.nowMs();
            this.commandTimedOut = false;
        }

        this.executeCommand(cmd, data);
        this.updateErrPin();
    }

    private executeCommand(cmd: number, data: number[]) {
        switch (cmd) {
            case CMD.GET_FIRMWARE_VERSION:
                // Product ID and firmware version are not modeled; report zeros.
                this.respond([0, 0, 0, 0]);
                break;
            case CMD.SET_PROTOCOL_OPTIONS:
                if ((data[0] ^ data[1]) === 0x7F) {
                    this.protocolOptions = data[0];
                } else {
                    this.setFlag(FLAG.PROTOCOL_ERROR);
                }
                break;
            case CMD.READ_EEPROM:
                // EEPROM settings are not modeled; report erased (0xFF) bytes.
                this.respond(new Array(data[1]).fill(0xFF));
                break;
            case CMD.WRITE_EEPROM:
                break; // accepted but ignored
            case CMD.REINITIALIZE:
            case CMD.RESET:
                this.powerOnReset();
                break;
            case CMD.GET_VARIABLES:
                this.respond(this.readVariables(data[0], data[1], data[2]));
                break;
            case CMD.SET_VARIABLE:
                this.writeVariable(data[0], data[1], decode14(data[2], data[3]));
                break;
            case CMD.COAST_NOW:
                for (const m of this.motors) {
                    m.targetSpeed = 0;
                    m.currentSpeed = 0;
                    m.brakeAmount = 0;
                }
                break;
            case CMD.CLEAR_MOTOR_FAULT:
                break; // motor faults are not modeled
            case CMD.CLEAR_LATCHED_STATUS_FLAGS:
                this.latchedFlags &= ~decode14(data[0], data[1]) & 0xFFFF;
                break;
            case CMD.SET_LATCHED_STATUS_FLAGS:
                this.latchedFlags |= decode14(data[0], data[1]) & LATCHED_FLAGS_MASK;
                break;
            case CMD.SET_BRAKING:
            case CMD.SET_BRAKING_NOW: {
                const m = this.motor(data[0]);
                if (!m) break;
                m.targetSpeed = 0;
                m.brakeAmount = Math.min(MAX_SPEED, decode14(data[1], data[2]));
                if (cmd === CMD.SET_BRAKING_NOW) m.currentSpeed = 0;
                break;
            }
            case CMD.SET_SPEED:
            case CMD.SET_SPEED_NOW:
            case CMD.SET_BUFFERED_SPEED: {
                const m = this.motor(data[0]);
                if (!m) break;
                const speed = decodeSpeed(data[1], data[2]);
                if (cmd === CMD.SET_BUFFERED_SPEED) {
                    m.bufferedSpeed = speed;
                } else {
                    m.targetSpeed = speed;
                    if (cmd === CMD.SET_SPEED_NOW) m.currentSpeed = speed;
                }
                break;
            }
            case CMD.SET_ALL_SPEEDS:
            case CMD.SET_ALL_SPEEDS_NOW:
            case CMD.SET_ALL_BUFFERED_SPEEDS:
                for (let i = 0; i * 2 + 1 < data.length && i < MOTOR_COUNT; i++) {
                    const speed = decodeSpeed(data[i * 2], data[i * 2 + 1]);
                    const m = this.motors[i];
                    if (cmd === CMD.SET_ALL_BUFFERED_SPEEDS) {
                        m.bufferedSpeed = speed;
                    } else {
                        m.targetSpeed = speed;
                        if (cmd === CMD.SET_ALL_SPEEDS_NOW) m.currentSpeed = speed;
                    }
                }
                break;
            case CMD.SET_ALL_SPEEDS_USING_BUFFERS:
            case CMD.SET_ALL_SPEEDS_NOW_USING_BUFFERS:
                for (const m of this.motors) {
                    m.targetSpeed = m.bufferedSpeed;
                    if (cmd === CMD.SET_ALL_SPEEDS_NOW_USING_BUFFERS) m.currentSpeed = m.bufferedSpeed;
                }
                break;
            case CMD.RESET_COMMAND_TIMEOUT:
                break; // handled above as a motor control command
        }
    }

    private respond(payload: number[]) {
        const bytes = payload.map(b => b & 0xFF);
        if (this.option(PROTOCOL_OPTION_CRC_FOR_RESPONSES)) {
            bytes.push(motoronCrc(bytes));
        }
        this.responseBuffer = bytes;
        this.responseIndex = 0;
    }

    // ---------------- Variables ----------------

    private readVariables(motorNumber: number, offset: number, length: number): number[] {
        const image = new Array(64).fill(0);
        const put16 = (at: number, value: number) => {
            image[at] = value & 0xFF;
            image[at + 1] = (value >> 8) & 0xFF;
        };

        if (motorNumber === 0) {
            image[VAR_PROTOCOL_OPTIONS] = this.protocolOptions;
            put16(VAR_STATUS_FLAGS, this.statusFlags());
            put16(VAR_VIN_VOLTAGE, this.vinRaw());
            put16(VAR_COMMAND_TIMEOUT, this.commandTimeout);
            image[VAR_ERROR_RESPONSE] = this.errorResponse;
            put16(VAR_ERROR_MASK, this.errorMask);
            image[VAR_JUMPER_STATE] = 0b10; // JMP1 not installed
        } else {
            const m = this.motor(motorNumber);
            if (m) {
                image[MVAR_PWM_MODE] = m.pwmMode;
                put16(MVAR_TARGET_SPEED, m.targetSpeed & 0xFFFF);
                put16(MVAR_TARGET_BRAKE_AMOUNT, m.brakeAmount);
                put16(MVAR_CURRENT_SPEED, Math.round(this.outputSpeed(m)) & 0xFFFF);
                put16(MVAR_BUFFERED_SPEED, m.bufferedSpeed & 0xFFFF);
                put16(MVAR_MAX_ACCEL_FORWARD, m.maxAccelForward);
                put16(MVAR_MAX_ACCEL_REVERSE, m.maxAccelReverse);
                put16(MVAR_MAX_DECEL_FORWARD, m.maxDecelForward);
                put16(MVAR_MAX_DECEL_REVERSE, m.maxDecelReverse);
            }
        }

        const out: number[] = [];
        for (let i = 0; i < length; i++) out.push(image[offset + i] ?? 0);
        return out;
    }

    private writeVariable(motorNumber: number, offset: number, value: number) {
        if (motorNumber === 0) {
            switch (offset) {
                case VAR_COMMAND_TIMEOUT: this.commandTimeout = value; break;
                case VAR_ERROR_RESPONSE: this.errorResponse = value & 3; break;
                case VAR_ERROR_MASK: this.errorMask = value; break;
                default: this.setFlag(FLAG.PROTOCOL_ERROR);
            }
            return;
        }

        const m = this.motor(motorNumber);
        if (!m) {
            this.setFlag(FLAG.PROTOCOL_ERROR);
            return;
        }
        const limit = Math.min(value, 6400);
        switch (offset) {
            case MVAR_PWM_MODE: m.pwmMode = value; break;
            case MVAR_MAX_ACCEL_FORWARD: m.maxAccelForward = limit; break;
            case MVAR_MAX_ACCEL_REVERSE: m.maxAccelReverse = limit; break;
            case MVAR_MAX_DECEL_FORWARD: m.maxDecelForward = limit; break;
            case MVAR_MAX_DECEL_REVERSE: m.maxDecelReverse = limit; break;
            default: break; // other settings (current limit, starting speed...) are accepted but not modeled
        }
    }

    // ---------------- Device behaviour ----------------

    private powerOnReset() {
        this.protocolOptions = DEFAULT_PROTOCOL_OPTIONS;
        this.latchedFlags = 1 << FLAG.RESET; // the reset flag counts as an error until cleared
        this.errorMask = DEFAULT_ERROR_MASK;
        this.errorResponse = 0;
        this.commandTimeout = DEFAULT_COMMAND_TIMEOUT;
        this.commandTimedOut = false;
        this.lastMotorCommandMs = this.nowMs();
        this.lastUpdateMs = this.nowMs();
        this.responseBuffer = [];
        this.motors = Array.from({length: MOTOR_COUNT}, () => ({
            targetSpeed: 0,
            currentSpeed: 0,
            bufferedSpeed: 0,
            brakeAmount: 0,
            pwmMode: 0,
            maxAccelForward: 0,
            maxAccelReverse: 0,
            maxDecelForward: 0,
            maxDecelReverse: 0,
            angle: 0,
        }));
    }

    private noPower(): boolean {
        return this.vin < MIN_VIN;
    }

    private statusFlags(): number {
        let flags = this.latchedFlags;
        if (this.commandTimedOut) flags |= 1 << FLAG.COMMAND_TIMEOUT;
        if (this.noPower()) flags |= 1 << FLAG.NO_POWER;
        if (flags & this.errorMask) flags |= 1 << FLAG.ERROR_ACTIVE;
        if (!(flags & (1 << FLAG.ERROR_ACTIVE)) && !this.noPower()) {
            flags |= 1 << FLAG.MOTOR_OUTPUT_ENABLED;
            if (this.motors.some(m => m.currentSpeed !== 0)) flags |= 1 << FLAG.MOTOR_DRIVING;
        }
        return flags;
    }

    private errorActive(): boolean {
        return (this.statusFlags() & (1 << FLAG.ERROR_ACTIVE)) !== 0;
    }

    /** Speed actually applied to the motor terminals (0 when stopped by an error or no power). */
    private outputSpeed(m: MotorState): number {
        if (this.errorActive() || this.noPower()) return 0;
        return m.currentSpeed;
    }

    private vinRaw(): number {
        // Inverse of the library's getVinVoltageMv() for M*256 Motorons with 5 V logic.
        return Math.round(this.vin * 1000 * 1024 * 47 / (5000 * 1047));
    }

    private setFlag(flag: number) {
        this.latchedFlags |= 1 << flag;
    }

    private option(bit: number): boolean {
        return (this.protocolOptions & (1 << bit)) !== 0;
    }

    private motor(number: number): MotorState | undefined {
        return number >= 1 && number <= MOTOR_COUNT ? this.motors[number - 1] : undefined;
    }

    private nowMs(): number {
        const cpu = AVRRunner.getInstance().board?.cpu;
        if (!cpu || !(cpu.frequency > 0)) return 0;
        return cpu.cycles * 1000 / cpu.frequency;
    }

    /** Advances timeouts and acceleration limits to the current simulated time. */
    private advance() {
        const now = this.nowMs();

        if (this.commandTimeout > 0 && now - this.lastMotorCommandMs > this.commandTimeout * 4) {
            if (!this.commandTimedOut) this.setFlag(FLAG.COMMAND_TIMEOUT_LATCHED);
            this.commandTimedOut = true;
        }
        if (this.noPower()) this.setFlag(FLAG.NO_POWER_LATCHED);

        const steps = Math.floor((now - this.lastUpdateMs) / UPDATE_PERIOD_MS);
        if (steps <= 0) return;
        this.lastUpdateMs += steps * UPDATE_PERIOD_MS;

        const stopped = this.errorActive() || this.noPower();
        for (const m of this.motors) {
            if (stopped) {
                // With the default error response the motors coast and forget their speed.
                m.currentSpeed = 0;
                if (this.errorActive()) m.targetSpeed = 0;
                continue;
            }
            for (let i = 0; i < steps && m.currentSpeed !== m.targetSpeed; i++) {
                m.currentSpeed = this.stepToward(m);
            }
        }
    }

    private stepToward(m: MotorState): number {
        const current = m.currentSpeed;
        const target = m.targetSpeed;
        const speedingUp = Math.abs(target) > Math.abs(current) && (current === 0 || Math.sign(target) === Math.sign(current));
        let limit: number;
        if (speedingUp) {
            limit = target > 0 ? m.maxAccelForward : m.maxAccelReverse;
        } else {
            limit = current > 0 ? m.maxDecelForward : m.maxDecelReverse;
        }
        if (limit === 0) return target; // 0 means "no limit"
        const delta = target - current;
        if (Math.abs(delta) <= limit) return target;
        // Never jump across zero in one step when slowing down.
        const next = current + Math.sign(delta) * limit;
        if (!speedingUp && Math.sign(next) !== Math.sign(current) && current !== 0) return 0;
        return next;
    }

    // ---------------- Visuals ----------------

    private scheduleRender() {
        if (!this.running) return;
        this.animationFrameId = requestAnimationFrame(() => {
            this.advance();
            this.updateErrPin();
            this.render();
            this.scheduleRender();
        });
    }

    /** ERR is driven high while an error is active, so the sketch can read it with digitalRead(). */
    private updateErrPin() {
        if (this.running && this.pins.err) {
            this.pins.err[0].digital.state = this.errorActive() ? PinState.High : PinState.Low;
        }
    }

    private render(idle = false) {
        const root = this.element;
        if (!root) return;

        const error = !idle && this.errorActive();
        const powered = !this.noPower();

        root.querySelector(".motoron-err-led")?.setAttribute("fill", error ? "#ef4444" : "#4b1d1d");
        root.querySelector(".motoron-pwr-led")?.setAttribute("fill", !idle && powered ? "#22c55e" : "#14361f");

        for (let i = 0; i < MOTOR_COUNT; i++) {
            const m = this.motors[i];
            const speed = idle || !m ? 0 : this.outputSpeed(m);
            const percent = Math.round(speed / MAX_SPEED * 100);

            const label = root.querySelector(`.motoron-speed-${i + 1}`);
            if (label) label.textContent = speed === 0 ? "stopped" : `${percent > 0 ? "+" : ""}${percent}%`;

            const bar = root.querySelector(`.motoron-bar-${i + 1}`);
            if (bar) {
                // The bar grows right of the motor's centre for forward, left for reverse.
                const width = Math.abs(speed) / MAX_SPEED * 24;
                bar.setAttribute("width", width.toFixed(1));
                bar.setAttribute("x", (speed >= 0 ? 262 : 262 - width).toFixed(1));
                bar.setAttribute("fill", speed >= 0 ? "#22c55e" : "#f97316");
            }

            const rotor = root.querySelector<SVGGElement>(`.motoron-rotor-${i + 1}`);
            if (rotor && m) {
                // Spin proportionally to speed; full speed is about 2 turns per second.
                m.angle = (m.angle + speed / MAX_SPEED * 12) % 360;
                rotor.style.transform = `rotate(${m.angle.toFixed(1)}deg)`;
            }
        }
    }
}
