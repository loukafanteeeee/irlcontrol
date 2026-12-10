/** Probe SNMP. Usage: node tools/test-snmp.js <host> [community] */
import * as Snmp from '../src/snmp.js';

const [host = '192.168.1.50', community = 'public'] = process.argv.slice(2);
try {
    const sys = await Snmp.get(host, community, [Snmp.OID_SYS_NAME, Snmp.OID_SYS_UPTIME]);
    console.log('sysName  :', sys[Snmp.OID_SYS_NAME]);
    console.log('sysUpTime:', sys[Snmp.OID_SYS_UPTIME], 'ticks =', Math.round(Number(sys[Snmp.OID_SYS_UPTIME] ?? 0) / 100), 's');
    const descr = await Snmp.walkColumn(host, community, Snmp.ROOT_IF_DESCR, 161, 1200, 12);
    const oper = await Snmp.walkColumn(host, community, Snmp.ROOT_IF_OPER, 161, 1200, 12);
    for (const [idx, name] of Object.entries(descr)) {
        console.log(`if${idx} [${oper[idx] === 1 ? 'up' : 'down'}] ${name}`);
    }
} catch (e) {
    console.error('FAIL:', e.message);
    process.exit(1);
}
