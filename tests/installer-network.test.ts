import assert from 'node:assert/strict';
import os from 'node:os';
import test from 'node:test';
import { lanIPv4Addresses, setupOrigins } from '../src/installer/network.js';

type Interfaces = ReturnType<typeof os.networkInterfaces>;

function entry(address: string, internal = false) {
  return {
    address,
    netmask: '255.255.255.0',
    family: 'IPv4' as const,
    mac: '00:00:00:00:00:00',
    internal,
    cidr: `${address}/24`,
  };
}

test('LAN discovery excludes loopback, link-local and container bridges', () => {
  const interfaces = {
    lo: [entry('127.0.0.1', true)],
    docker0: [entry('172.17.0.1')],
    eth0: [entry('192.168.1.10'), entry('169.254.10.2')],
    enp1s0: [entry('192.168.1.40')],
  } as InterfaceList;
  assert.deepEqual(lanIPv4Addresses(interfaces), ['192.168.1.10', '192.168.1.40']);
  assert.deepEqual(lanIPv4Addresses({ docker0: [entry('172.17.0.1')] } as InterfaceList), ['172.17.0.1']);
});

type InterfaceList = Interfaces;

test('insecure LAN mode offers the local and each LAN origin with one target', () => {
  const origins = setupOrigins({
    publicUrl: 'http://192.168.1.10:3300',
    host: '0.0.0.0',
    port: 3300,
    cookieSecure: false,
    lanAddresses: ['192.168.1.10', '192.168.1.20'],
  });
  assert.deepEqual(origins, [
    { label: 'LAN', url: 'http://192.168.1.10:3300' },
    { label: 'This host', url: 'http://127.0.0.1:3300' },
    { label: 'LAN', url: 'http://192.168.1.20:3300' },
  ]);
});

test('secure proxy mode does not advertise unusable HTTP LAN links', () => {
  const origins = setupOrigins({
    publicUrl: 'https://chat.example.com',
    host: '127.0.0.1',
    port: 3300,
    cookieSecure: true,
    lanAddresses: ['192.168.1.10'],
  });
  assert.deepEqual(origins, [{ label: 'Public', url: 'https://chat.example.com' }]);
});

test('plain HTTP public and direct origins can coexist', () => {
  const origins = setupOrigins({
    publicUrl: 'http://chat.example.com',
    host: '0.0.0.0',
    port: 3300,
    cookieSecure: false,
    lanAddresses: ['192.168.1.10'],
  });
  assert.deepEqual(origins, [
    { label: 'Public', url: 'http://chat.example.com' },
    { label: 'This host', url: 'http://127.0.0.1:3300' },
    { label: 'LAN', url: 'http://192.168.1.10:3300' },
  ]);
});
