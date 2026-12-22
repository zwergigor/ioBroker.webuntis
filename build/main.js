"use strict";
/*
 * Created with @iobroker/create-adapter v2.0.2
 */
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    Object.defineProperty(o, k2, { enumerable: true, get: function() { return m[k]; } });
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || function (mod) {
    if (mod && mod.__esModule) return mod;
    var result = {};
    if (mod != null) for (var k in mod) if (k !== "default" && Object.prototype.hasOwnProperty.call(mod, k)) __createBinding(result, mod, k);
    __setModuleDefault(result, mod);
    return result;
};
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
// The adapter-core module gives you access to the core ioBroker functions
// you need to create an adapter
const utils = __importStar(require("@iobroker/adapter-core"));
const webuntis_1 = __importDefault(require("webuntis"));
// Load your modules here, e.g.:
// import * as fs from "fs";
class Webuntis extends utils.Adapter {
    constructor(options = {}) {
        super({
            ...options,
            name: "webuntis",
        });
        // Fix: Zustand fuer den sequentiellen Lesevorgang
        this.reading = false;
        this.readingSince = 0;
        this.unloaded = false;
        this.written = {};
        this.weeklyTeachers = {};
        this.anonymousLogin = false;
        this.loginSuccessful = false;
        this.numberOfDays = 5;
        this.on("ready", this.onReady.bind(this));
        this.on("stateChange", this.onStateChange.bind(this));
        this.on("unload", this.onUnload.bind(this));
        this.class_id = 0;
    }
    /**
     * Is called when databases are connected and adapter received configuration.
     */
    async onReady() {
        if (this.config.baseUrl == "") {
            this.log.error("No baseUrl set");
            return;
        }
        if (this.config.school == "") {
            this.log.error("No school set");
            return;
        }
        if (this.config.username == "") {
            this.anonymousLogin = true;
            this.log.info("No username set");
        }
        if (this.config.client_secret == "") {
            this.log.info("No password set");
            this.anonymousLogin = true;
        }
        if (this.config.class == "") {
            this.log.info("No class set - we would need this for anonymous login");
            if (this.anonymousLogin) {
                this.log.error("not enough data to login in - please check configuration !");
                return;
            }
        }
        else {
            //Anonymous login startet
            const untis = new webuntis_1.default.WebUntisAnonymousAuth(this.config.school, this.config.baseUrl);
            this.subscribeStates("info.refresh");
            untis
                .login()
                .then(async () => {
                this.log.info("Anonymous Login sucessful");
                //search class id
                await untis
                    .getClasses()
                    .then((classes) => {
                    for (const objClass of classes) {
                        if (objClass.name == this.config.class) {
                            this.log.debug("Class found with id:" + objClass.id);
                            this.class_id = objClass.id;
                        }
                    }
                })
                    .catch(async (error) => {
                    this.log.error(error);
                    this.log.error("Login WebUntis failed");
                    await this.setStateAsync("info.connection", false, true);
                });
                if (this.class_id > 0) {
                    // Now we can start
                    this.loginSuccessful = true;
                }
                else {
                    this.log.error("Class not found");
                }
            })
                .catch((err) => {
                this.log.error(err);
                this.log.error("Maybe anonymous login not supported - leave class empty to skip anonymous login");
            });
        }
        if (!this.anonymousLogin) {
            // Testen ob der Login funktioniert
            let untis;
            // Test to login to WebUntis
            if (this.config.login_method == "PasswordLogin") {
                untis = new webuntis_1.default(this.config.school, this.config.username, this.config.client_secret, this.config.baseUrl);
                this.log.info("WebUntis Login with password");
            }
            else {
                untis = new webuntis_1.default.WebUntisSecretAuth(this.config.school, this.config.username, this.config.client_secret, this.config.baseUrl);
                this.log.info("WebUntis Login with Secret");
            }
            untis
                .login()
                .then(async () => {
                this.log.info("WebUntis Login sucessful");
                // Now we can start
                this.loginSuccessful = true;
            })
                .catch(async (error) => {
                this.log.error(error);
                this.log.error("Login WebUntis failed");
                await this.setStateAsync("info.connection", false, true);
            });
        }
        this.setTimeout(() => {
            if (this.loginSuccessful || !this.anonymousLogin)
                this.readDataFromWebUntis();
        }, 3000);
    }
    //--------------------------------------------------------------------------------------
    onStateChange(id, state) {
        if (state) {
            // The state was changed
            this.log.info(`state ${id} changed: ${state.val} (ack = ${state.ack})`);
            if (id.indexOf("info.refresh") != -1) {
                if (state.val == true) {
                    this.setStateAsync("info.refresh", false, true);
                    this.readDataFromWebUntis();
                }
            }
        }
        else {
            // The state was deleted
            this.log.info(`state ${id} deleted`);
        }
    }
    /**
     * Is called when adapter shuts down - callback has to be called under any circumstances!
     */
    onUnload(callback) {
        try {
            this.unloaded = true;
            callback();
            this.clearTimeout(this.startHourScheduleTimeout);
            this.clearTimeout(this.timeoutRead);
        }
        catch (e) {
            callback();
        }
    }
    // -------------------------------------------------------------------------------------------------
    startHourSchedule() {
        let msToNextTime = this.getMillisecondsToNextFullHour();
        const today = new Date().getHours();
        if (today >= 6 && today < 8) {
            // do more updates in the morning
            msToNextTime = 15 * 60 * 1000; // 15 minutes
        }
        if (this.startHourScheduleTimeout) {
            this.log.debug("clearing old refresh timeout");
            this.clearTimeout(this.startHourScheduleTimeout);
        }
        this.startHourScheduleTimeout = this.setTimeout(() => {
            this.log.debug("Read new data from WebUntis");
            this.startHourScheduleTimeout = null;
            this.readDataFromWebUntis();
        }, msToNextTime);
    }
    // -------------------------------------------------------------------------------------------------
    // Neu (Fix): Der gesamte Lesevorgang laeuft jetzt streng nacheinander.
    //  1. persoenlicher Plan fuer alle Tage holen (nur lesen, nichts schreiben)
    //  2. Klassenplan fuer dieselben Tage holen (nur lesen, nichts schreiben)
    //  3. beides im Speicher zusammenfuehren (Zuordnung ueber die Stunden-ID, nicht ueber die Position)
    //  4. jeden Tag einmal komplett schreiben
    // Schlaegt ein Abruf fehl, bleiben die bisherigen Daten dieses Tages unveraendert stehen.
    // -------------------------------------------------------------------------------------------------
    createPersonalUntis() {
        if (this.config.login_method == "PasswordLogin") {
            return new webuntis_1.default(this.config.school, this.config.username, this.config.client_secret, this.config.baseUrl);
        }
        return new webuntis_1.default.WebUntisSecretAuth(this.config.school, this.config.username, this.config.client_secret, this.config.baseUrl);
    }
    sleep(ms) {
        return new Promise((resolve) => {
            this.timeoutRead = this.setTimeout(() => resolve(), ms);
        });
    }
    async fetchRetry(label, fn) {
        for (let attempt = 0; attempt < 2; attempt++) {
            try {
                return await fn();
            }
            catch (error) {
                this.log.debug("Read " + label + " failed (try " + (attempt + 1) + "): " + error);
                if (attempt == 0 && !this.unloaded)
                    await this.sleep(2000);
            }
        }
        this.log.warn("Cannot read " + label + " - keeping the previous data - possible block by school");
        return null;
    }
    dateKey(d) {
        return String(d.getFullYear()) + String(d.getMonth() + 1).padStart(2, "0") + String(d.getDate()).padStart(2, "0");
    }
    // Liest alle Tage; liefert die Daten je Tag (null = Abruf fehlgeschlagen)
    async fetchDays(label, fetchDay, dates) {
        const outDates = [];
        const days = [];
        if (!dates) {
            // Tag 0: heute, wenn heute leer ist der naechste Arbeitstag. Die weiteren Tage folgen darauf.
            let base = new Date();
            let first = await this.fetchRetry(label + " day 0", () => fetchDay(base));
            if (first && first.length == 0) {
                this.log.info("No timetable Today, search next working day");
                base = this.getNextWorkDay(new Date());
                first = await this.fetchRetry(label + " day 0 (next working day)", () => fetchDay(base));
            }
            for (let day = 0; day < this.numberOfDays; day++) {
                const d = new Date(base);
                d.setDate(d.getDate() + day);
                outDates.push(d);
            }
            days.push(first);
        }
        else {
            outDates.push(...dates);
            days.push(await this.fetchRetry(label + " day 0", () => fetchDay(dates[0])));
        }
        for (let day = 1; day < this.numberOfDays; day++) {
            const d = outDates[day];
            days.push(await this.fetchRetry(label + " day +" + day, () => fetchDay(d)));
        }
        return { dates: outDates, days };
    }
    async readAll() {
        const hasClass = this.config.class != "" && this.class_id > 0;
        let dates;
        let own;
        let cls;
        // ---- 1. persoenlicher Plan -------------------------------------------------------------
        if (!this.anonymousLogin) {
            this.log.debug("Reading personal data");
            try {
                const untis = this.createPersonalUntis();
                await untis.login();
                await this.setStateAsync("info.connection", true, true);
                try {
                    const weeklyTimetable = await untis.getOwnTimetableForWeek(new Date(), 1);
                    this.storeWeeklyTeacherData(weeklyTimetable);
                }
                catch (error) {
                    this.log.warn("Cannot read weekly timetable with teachers: " + error);
                }
                const r = await this.fetchDays("OwnTimetable", (d) => untis.getOwnTimetableFor(d));
                dates = r.dates;
                own = r.days;
                this.log.debug("Load Message center");
                untis
                    .getNewsWidget(new Date())
                    .then((newsFeed) => {
                    this.log.debug("Get news feed from API");
                    this.log.debug(JSON.stringify(newsFeed));
                    this.setNewsFeed(newsFeed);
                })
                    .catch(async (error) => {
                    this.log.info("Cannot read Message Center - possible block by scool");
                    this.log.debug(error);
                });
                untis
                    .getInbox()
                    .then((messages) => {
                    this.log.debug("Get inbox from API");
                    this.log.debug(JSON.stringify(messages));
                    this.setInbox(messages);
                })
                    .catch(async (error) => {
                    this.log.info("Cannot read Inbox - possible block by scool");
                    this.log.debug(error);
                });
            }
            catch (error) {
                this.log.error(String(error));
                this.log.error("Login WebUntis failed");
                await this.setStateAsync("info.connection", false, true);
            }
        }
        if (this.unloaded)
            return;
        // ---- 2. Klassenplan --------------------------------------------------------------------
        if (hasClass) {
            if (own)
                await this.sleep(2000);
            try {
                const untis = new webuntis_1.default.WebUntisAnonymousAuth(this.config.school, this.config.baseUrl);
                await untis.login();
                this.log.debug("WebUntis Anonymous Login sucessful");
                await this.setStateAsync("info.connection", true, true);
                const r = await this.fetchDays("class timetable", (d) => untis.getTimetableFor(d, this.class_id, webuntis_1.default.TYPES.CLASS), dates);
                dates = r.dates;
                cls = r.days;
            }
            catch (error) {
                this.log.error(String(error));
                this.log.error("Login Anonymous WebUntis failed");
                await this.setStateAsync("info.connection", false, true);
            }
        }
        if (this.unloaded || !dates)
            return;
        // ---- 3./4. zusammenfuehren und schreiben ---------------------------------------------------
        const summary = [];
        for (let day = 0; day < this.numberOfDays; day++) {
            const date = dates[day];
            const merged = this.mergeDay(day, own ? own[day] : null, cls ? cls[day] : null);
            if (merged === null) {
                summary.push(day + ":kept");
                continue;
            }
            const written = await this.writeDay(day, merged, date);
            summary.push(day + ":" + (written ? merged.length : "kept"));
        }
        this.log.info("Timetable updated (lessons per day) " + summary.join(" "));
    }
    // Fuehrt persoenlichen Plan und Klassenplan eines Tages zusammen. null = Tag nicht aktualisieren.
    mergeDay(day, own, cls) {
        const sortByTime = (l) => l.slice().sort((a, b) => a.startTime - b.startTime);
        if (this.anonymousLogin) {
            // ohne Anmeldung gibt es nur den Klassenplan
            return cls === null ? null : sortByTime(cls);
        }
        if (own === null)
            return null; // persoenlicher Abruf fehlgeschlagen
        const mine = sortByTime(own);
        if (!this.config.class || this.class_id <= 0)
            return mine; // Klassenplan gar nicht konfiguriert
        if (cls === null) {
            // Klassenplan sollte gelesen werden, ging aber nicht: bereits geschriebenen Tag nicht mit unvollstaendigen
            // Daten (ohne Ausfall-/Vertretungsinfos) ueberschreiben
            return this.written[day] && this.written[day].count > 0 ? null : mine;
        }
        const used = new Set();
        const sameName = (a, b) => (a.su && a.su[0] ? a.su[0].name : "") === (b.su && b.su[0] ? b.su[0].name : "");
        return mine.map((lesson) => {
            let match = -1;
            for (let i = 0; i < cls.length && match < 0; i++)
                if (!used.has(i) && cls[i].id === lesson.id)
                    match = i;
            for (let i = 0; i < cls.length && match < 0; i++) {
                if (!used.has(i) && cls[i].startTime === lesson.startTime && cls[i].endTime === lesson.endTime && sameName(cls[i], lesson))
                    match = i;
            }
            if (match < 0)
                return lesson; // nicht im Klassenplan: persoenliche Daten unveraendert
            used.add(match);
            const c = cls[match];
            const merged = { ...lesson, ...c };
            if (!c.te || c.te.length == 0)
                merged.te = lesson.te;
            if (!c.ro || c.ro.length == 0)
                merged.ro = lesson.ro;
            if (!c.su || c.su.length == 0)
                merged.su = lesson.su;
            return merged;
        });
    }
    // ----------------------------------------------------------------------------
    readDataFromWebUntis() {
        // der naechste Lauf wird immer eingeplant (auch wenn jetzt einer laeuft oder ein Fehler passiert)
        this.startHourSchedule();
        if (this.reading && Date.now() - this.readingSince < 10 * 60 * 1000) {
            this.log.info("Read from WebUntis is still running - skipped");
            return;
        }
        this.reading = true;
        this.readingSince = Date.now();
        this.readAll()
            .catch((error) => {
            this.log.error("Reading WebUntis failed: " + error);
        })
            .then(() => {
            this.reading = false;
        });
    }
    // ----------------------------------------------------------------------------
    //FUnktion for Inbox Data
    async setInbox(messages) {
        await this.setObjectNotExistsAsync("inbox.inbox-date", {
            type: "state",
            common: {
                name: "inbox-date",
                role: "value",
                type: "string",
                write: false,
                read: true,
            },
            native: {},
        }).catch((error) => {
            this.log.error(error);
        });
        await this.setStateAsync("inbox.inbox-date", new Date().toString(), true);
        let index = 0;
        for (const message of messages.incomingMessages) {
            await this.setObjectNotExistsAsync("inbox." + index + ".subject", {
                type: "state",
                common: {
                    name: "subject",
                    role: "value",
                    type: "string",
                    write: false,
                    read: true,
                },
                native: {},
            }).catch((error) => {
                this.log.error(error);
            });
            await this.setStateAsync("inbox." + index + ".subject", message.subject, true);
            await this.setObjectNotExistsAsync("inbox." + index + ".contentPreview", {
                type: "state",
                common: {
                    name: "contentPreview",
                    role: "value",
                    type: "string",
                    write: false,
                    read: true,
                },
                native: {},
            }).catch((error) => {
                this.log.error(error);
            });
            await this.setStateAsync("inbox." + index + ".contentPreview", message.contentPreview, true);
            //Count Element
            index = index + 1;
        }
        this.deleteOldInboxObject(index);
    }
    // ----------------------------------------------------------------------------
    //Function for Newsfeed
    async setNewsFeed(newsFeed) {
        await this.setObjectNotExistsAsync("newsfeed.newsfeed-date", {
            type: "state",
            common: {
                name: "newsfeed-date",
                role: "value",
                type: "string",
                write: false,
                read: true,
            },
            native: {},
        }).catch((error) => {
            this.log.error(error);
        });
        await this.setStateAsync("newsfeed.newsfeed-date", new Date().toString(), true);
        let index = 0;
        for (const feed of newsFeed.messagesOfDay) {
            await this.setObjectNotExistsAsync("newsfeed." + index + ".subject", {
                type: "state",
                common: {
                    name: "subject",
                    role: "value",
                    type: "string",
                    write: false,
                    read: true,
                },
                native: {},
            }).catch((error) => {
                this.log.error(error);
            });
            await this.setStateAsync("newsfeed." + index + ".subject", feed.subject, true);
            await this.setObjectNotExistsAsync("newsfeed." + index + ".text", {
                type: "state",
                common: {
                    name: "text",
                    role: "value",
                    type: "string",
                    write: false,
                    read: true,
                },
                native: {},
            }).catch((error) => {
                this.log.error(error);
            });
            await this.setStateAsync("newsfeed." + index + ".text", feed.text, true);
            //Count Element
            index = index + 1;
        }
        this.deleteOldNewsFeedObject(index);
    }
    // ----------------------------------------------------------------------------
    // Neu (Fix): Lehrer aus der Wochenabfrage werden nur gemerkt und beim Schreiben der Stunde verwendet,
    // wenn der Plan selbst keinen Lehrer enthaelt. Es werden keine Teil-Eintraege mehr angelegt.
    storeWeeklyTeacherData(weeklyTimetable) {
        var _a, _b;
        this.weeklyTeachers = {};
        for (const entry of Array.isArray(weeklyTimetable) ? weeklyTimetable : []) {
            const teachers = Array.isArray(entry.teachers) ? entry.teachers : [];
            const teacher = teachers[0];
            if (!teacher)
                continue;
            const element = teacher.element || {};
            const key = String(entry.date) + ":" + String(entry.startTime);
            if (!this.weeklyTeachers[key])
                this.weeklyTeachers[key] = { name: element.name || "", id: (_b = (_a = teacher.id) !== null && _a !== void 0 ? _a : element.id) !== null && _b !== void 0 ? _b : null };
        }
    }
    async putState(id, name, type, value) {
        await this.setObjectNotExistsAsync(id, {
            type: "state",
            common: { name: name, role: "value", type: type, write: false, read: true },
            native: {},
        }).catch((error) => {
            this.log.error(error);
        });
        await this.setStateAsync(id, value === undefined ? null : value, true);
    }
    // Schreibt einen Tag komplett. Liefert false, wenn der Tag bewusst unveraendert blieb.
    async writeDay(dayindex, timetable, timetableDate) {
        var _a;
        const dkey = this.dateKey(timetableDate);
        // Ein einzelner leerer Abruf fuer einen Tag, der bisher Stunden hatte, loescht noch nichts (kurzzeitige Aussetzer).
        // Erst wenn der naechste Abruf ebenfalls leer ist, wird der Tag geleert.
        const prev = this.written[dayindex];
        if (timetable.length == 0 && prev && prev.count > 0 && prev.date == dkey && !prev.emptyOnce) {
            prev.emptyOnce = true;
            this.log.info("Day " + dayindex + " came back empty - keeping previous data until confirmed");
            return false;
        }
        await this.putState(dayindex + ".timetable-date", "timetable-date", "string", timetableDate.toString());
        let minTime = 2399;
        let maxTime = 0;
        let exceptions = false;
        let index = 0;
        for (const element of timetable) {
            const path = dayindex + "." + index.toString();
            this.log.debug("Element " + path + ": " + JSON.stringify(element));
            const su = element.su && element.su.length > 0 ? element.su[0] : null;
            const te = element.te && element.te.length > 0 ? element.te[0] : null;
            const ro = element.ro && element.ro.length > 0 ? element.ro[0] : null;
            const weekly = this.weeklyTeachers[dkey + ":" + element.startTime];
            const orgteacher = te && te["orgname"] !== undefined ? te["orgname"] : null;
            const orgroom = ro && ro["orgname"] !== undefined ? ro["orgname"] : null;
            let code = "regular";
            if (element.code == "cancelled" || element.code == "irregular")
                code = element.code;
            else if (orgteacher !== null || orgroom !== null)
                code = "irregular";
            if (code != "regular")
                exceptions = true;
            if (minTime > element.startTime)
                minTime = element.startTime;
            if (maxTime < element.endTime)
                maxTime = element.endTime;
            await this.putState(path + ".startTime", "startTime", "string", webuntis_1.default.convertUntisTime(element.startTime, timetableDate).toString());
            await this.putState(path + ".endTime", "endTime", "string", webuntis_1.default.convertUntisTime(element.endTime, timetableDate).toString());
            await this.putState(path + ".name", "name", "string", su ? su.name : null);
            await this.putState(path + ".longname", "longname", "string", su ? su.longname : null);
            await this.putState(path + ".teacher", "teacher", "string", te ? (_a = te.longname) !== null && _a !== void 0 ? _a : te.name : weekly ? weekly.name : null);
            await this.putState(path + ".orgteacher", "orgteacher", "string", orgteacher);
            await this.putState(path + ".room", "room", "string", ro ? ro.name : null);
            await this.putState(path + ".orgroom", "orgroom", "string", orgroom);
            await this.putState(path + ".code", "code", "string", code);
            index = index + 1;
        }
        if (index > 0) {
            await this.putState(dayindex + ".minTime", "minTime", "string", webuntis_1.default.convertUntisTime(minTime, timetableDate).toString());
            await this.putState(dayindex + ".maxTime", "maxTime", "string", webuntis_1.default.convertUntisTime(maxTime, timetableDate).toString());
        }
        await this.putState(dayindex + ".exceptions", "exceptions", "boolean", exceptions);
        // alles ueber der letzten Stunde loeschen (auch Reste unvollstaendiger Eintraege)
        await this.deleteOldTimetableObject(dayindex, index);
        this.written[dayindex] = { date: dkey, count: index, emptyOnce: false };
        return true;
    }
    //Helpfunction
    async deleteOldInboxObject(index) {
        const delObject = await this.getObjectAsync("inbox." + index + ".subject");
        if (delObject) {
            this.log.debug("Object for deleting found - " + index.toString());
            await this.delObjectAsync("inbox." + index, { recursive: true });
            // Have one delted, next round
            await this.deleteOldInboxObject(index + 1);
        }
    }
    async deleteOldNewsFeedObject(index) {
        const delObject = await this.getObjectAsync("newsfeed." + index + ".text");
        if (delObject) {
            this.log.debug("Object for deleting found - " + index.toString());
            await this.delObjectAsync("newsfeed." + index, { recursive: true });
            // Have one delted, next round
            await this.deleteOldNewsFeedObject(index + 1);
        }
    }
    async deleteOldTimetableObject(dayindex, index) {
        // Neu (Fix): sucht ab "index" weiter und bricht erst nach 3 Luecken in Folge ab; erkennt auch unvollstaendige Eintraege
        let misses = 0;
        for (let i = index; misses < 3 && i < index + 60; i++) {
            const path = dayindex + "." + i.toString();
            const found = (await this.getObjectAsync(path + ".startTime")) || (await this.getObjectAsync(path + ".name")) || (await this.getObjectAsync(path + ".teacher"));
            if (found) {
                this.log.debug("Object for deleting found: " + path);
                await this.delObjectAsync(path, { recursive: true });
                misses = 0;
            }
            else {
                misses++;
            }
        }
    }
    getNextWorkDay(date) {
        const d = new Date(+date);
        const day = d.getDay() || 7;
        d.setDate(d.getDate() + (day > 4 ? 8 - day : 1));
        return d;
    }
    //thanks to klein0r
    getMillisecondsToNextFullHour() {
        const now = new Date();
        const nextHour = new Date(now.getFullYear(), now.getMonth(), now.getDate(), now.getHours() + 1, 0, 5, 0); // add 5 seconds to ensure we are in the next hour
        return nextHour.getTime() - now.getTime();
    }
}
if (require.main !== module) {
    // Export the constructor in compact mode
    module.exports = (options) => new Webuntis(options);
}
else {
    // otherwise start the instance directly
    (() => new Webuntis())();
}
//# sourceMappingURL=main.js.map
