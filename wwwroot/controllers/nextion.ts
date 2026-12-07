import {Controller} from "./controller";
import {AVRRunner} from "@lib/execute";
import {PinState} from "@lib/avr8js";

export class NX3224T024 extends Controller {
    private canvas: HTMLCanvasElement;
    private context: CanvasRenderingContext2D;
    private bytes: number[] = [];
    private receiving = false;
    private running = false;
    private generation = 0;
    private sendxy = false;
    private page = 0;
    private bkcmd = 0;
    private transmitEnd = 0;

    setup() {
        this.cleanup();
        this.running = true;
        this.canvas = this.element.querySelector<HTMLCanvasElement>(".nextion-screen");
        this.context = this.canvas.getContext("2d");
        this.bytes = [];
        this.sendxy = false;
        this.page = 0;
        this.bkcmd = 0;
        this.transmitEnd = 0;
        this.context.fillStyle = "black";
        this.context.fillRect(0, 0, 320, 240);
        this.pins.txd[0].digital.state = PinState.High;
        const generation = this.generation;
        this.pins.rxd[0].digital.addListener(state => {
            if (this.running && generation === this.generation && state === PinState.Low && !this.receiving) {
                this.receiveByte();
            }
        });
        this.canvas.addEventListener("pointerdown", this.press);
        this.canvas.addEventListener("pointerup", this.release);
    }

    cleanup() {
        this.running = false;
        this.generation++;
        this.receiving = false;
        this.canvas?.removeEventListener("pointerdown", this.press);
        this.canvas?.removeEventListener("pointerup", this.release);
        if (this.canvas) this.canvas.style.opacity = "1";
    }

    private get bitCycles() { return AVRRunner.getInstance().board.cpu.frequency / 9600; }

    private receiveByte() {
        this.receiving = true;
        const cpu = AVRRunner.getInstance().board.cpu;
        const generation = this.generation;
        let byte = 0;
        for (let bit = 0; bit < 8; bit++) {
            cpu.addClockEvent(() => {
                if (generation !== this.generation) return;
                if (this.pins.rxd[0].digital.state === PinState.High) byte |= 1 << bit;
            }, Math.round((1.5 + bit) * this.bitCycles));
        }
        cpu.addClockEvent(() => {
            if (generation !== this.generation) return;
            this.receiving = false;
            if (this.pins.rxd[0].digital.state === PinState.High) this.acceptByte(byte);
        }, Math.round(9.5 * this.bitCycles));
    }

    private acceptByte(byte: number) {
        this.bytes.push(byte);
        const n = this.bytes.length;
        if (n >= 3 && this.bytes.slice(-3).every(value => value === 255)) {
            const command = String.fromCharCode(...this.bytes.slice(0, -3));
            this.bytes = [];
            this.command(command);
        } else if (n > 1024) {
            this.bytes = [];
            this.transmit([0x24]);
        }
    }

    private color(value: string) {
        const n = Number(value);
        if (!Number.isInteger(n) || n < 0 || n > 65535) throw new Error("Invalid RGB565");
        return `rgb(${Math.round(((n >> 11) & 31) * 255 / 31)},${Math.round(((n >> 5) & 63) * 255 / 63)},${Math.round((n & 31) * 255 / 31)})`;
    }

    private command(command: string) {
        let match: RegExpMatchArray;
        try {
            if ((match = command.match(/^cls (\d+)$/))) {
                this.context.fillStyle = this.color(match[1]);
                this.context.fillRect(0, 0, 320, 240);
            } else if ((match = command.match(/^fill (\d+),(\d+),(\d+),(\d+),(\d+)$/))) {
                this.context.fillStyle = this.color(match[5]);
                this.context.fillRect(+match[1], +match[2], +match[3], +match[4]);
            } else if ((match = command.match(/^xstr (\d+),(\d+),(\d+),(\d+),(\d+),(\d+),(\d+),([012]),([012]),([013]),"(.*)"$/))) {
                const [,x,y,w,h,font,fg,bg,align,vertical,mode,text] = match;
                if (+font !== 0 || +mode === 0) { this.result(false); return; }
                this.context.save();
                this.context.beginPath();
                this.context.rect(+x,+y,+w,+h);
                this.context.clip();
                if (+mode === 1) {
                    this.context.fillStyle = this.color(bg);
                    this.context.fillRect(+x,+y,+w,+h);
                }
                this.context.fillStyle = this.color(fg);
                this.context.font = "20px sans-serif";
                this.context.textAlign = ["left","center","right"][+align] as CanvasTextAlign;
                this.context.textBaseline = ["top","middle","bottom"][+vertical] as CanvasTextBaseline;
                this.context.fillText(text.replace(/\\r/g,"\n").replace(/\\"/g,'"').replace(/\\\\/g,"\\"),+x + +w * +align / 2,+y + +h * +vertical / 2);
                this.context.restore();
            } else if ((match = command.match(/^page (\d+)$/))) {
                this.page = +match[1];
                this.context.clearRect(0,0,320,240);
            } else if (command === "sendme") {
                this.transmit([0x66,this.page]); return;
            } else if ((match = command.match(/^sendxy=([01])$/))) {
                this.sendxy = match[1] === "1";
            } else if ((match = command.match(/^dim=(\d+)$/)) && +match[1] <= 100) {
                this.canvas.style.opacity = String(+match[1] / 100);
            } else if ((match = command.match(/^bkcmd=([0-3])$/))) {
                this.bkcmd = +match[1];
            } else if (command !== "thsp=0") {
                this.result(false); return;
            }
            this.result(true);
        } catch {
            this.result(false);
        }
    }

    private result(success: boolean) {
        if (this.bkcmd === 3 || this.bkcmd === (success ? 1 : 2)) this.transmit([success ? 1 : 0]);
    }

    private transmit(payload: number[]) {
        const cpu = AVRRunner.getInstance().board.cpu;
        const generation = this.generation;
        let delay = Math.max(1,this.transmitEnd - cpu.cycles);
        for (const byte of [...payload,255,255,255]) {
            for (let bit = -1; bit <= 8; bit++) {
                const high = bit === 8 || (bit >= 0 && ((byte >> bit) & 1) !== 0);
                cpu.addClockEvent(() => {
                    if (generation === this.generation && this.running)
                        this.pins.txd[0].digital.state = high ? PinState.High : PinState.Low;
                }, Math.round(delay));
                delay += this.bitCycles;
            }
        }
        this.transmitEnd = cpu.cycles + delay;
    }

    private touch(event: PointerEvent, pressed: boolean) {
        if (!this.running) return;
        event.stopPropagation();
        event.preventDefault();
        if (pressed) this.canvas.setPointerCapture(event.pointerId);
        if (!this.sendxy) return;
        const rect = this.canvas.getBoundingClientRect();
        const x = Math.max(0,Math.min(319,Math.floor((event.clientX - rect.left) * 320 / rect.width)));
        const y = Math.max(0,Math.min(239,Math.floor((event.clientY - rect.top) * 240 / rect.height)));
        this.transmit([0x67,x >> 8,x & 255,y >> 8,y & 255,pressed ? 1 : 0]);
    }

    private press = (event: PointerEvent) => this.touch(event,true);
    private release = (event: PointerEvent) => this.touch(event,false);
}
