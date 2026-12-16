<?php

use CodeIgniter\Router\RouteCollection;

/** @var RouteCollection $routes */
$routes->options('api/(:any)', 'Api::preflight');

$routes->post('api/login', 'Api::login');
$routes->post('api/logout', 'Api::logout');
$routes->post('api/change-password', 'Api::changePassword');
$routes->get('api/me', 'Api::me');
$routes->get('api/public-events', 'Api::publicEvents');
$routes->post('api/register', 'Api::register');
$routes->get('api/auth/config', 'Auth::config');
$routes->post('api/auth/google', 'Auth::google');
$routes->post('api/auth/otp/request', 'Auth::requestOtp');
$routes->post('api/auth/otp/verify', 'Auth::verifyOtp');

$routes->get('api/events', 'Api::events');
$routes->post('api/events', 'Api::addEvent');
$routes->put('api/events/(:num)', 'Api::updateEvent/$1');
$routes->delete('api/events/(:num)', 'Api::deleteEvent/$1');
$routes->get('api/events/(:num)/members', 'Api::eventMembers/$1');
$routes->post('api/events/(:num)/members', 'Api::addEventMember/$1');

$routes->get('api/sessions', 'Api::sessions');
$routes->post('api/sessions', 'Api::addSession');
$routes->put('api/sessions/(:num)', 'Api::updateSession/$1');
$routes->delete('api/sessions/(:num)', 'Api::deleteSession/$1');
$routes->get('api/sessions/(:num)', 'Api::sessionDetails/$1');
$routes->get('api/sessions/(:num)/checkins', 'Api::sessionCheckins/$1');

$routes->get('api/delegates', 'Api::delegates');
$routes->post('api/delegates', 'Api::addDelegate');
$routes->post('api/checkin', 'Api::checkin');

$routes->get('api/leads', 'Api::listLeads');
$routes->post('api/lead', 'Api::lead');

$routes->get('api/polls', 'Api::polls');
$routes->post('api/polls', 'Api::addPoll');
$routes->put('api/polls/(:num)', 'Api::updatePoll/$1');
$routes->post('api/polls/vote', 'Api::votePoll');

$routes->get('api/networking', 'Api::networking');
$routes->post('api/networking/connect', 'Api::connectUser');
$routes->put('api/networking/(:num)', 'Api::respondNetworking/$1');

$routes->get('api/stats', 'Api::stats');
$routes->get('api/my-pass', 'Api::myPass');
$routes->put('api/sponsor-package', 'Api::saveSponsorPackage');
$routes->get('api/reminders', 'Api::reminders');
$routes->post('api/reminders/log', 'Api::logReminders');
$routes->get('api/email/logs', 'Api::emailLogs');
$routes->post('api/email/log', 'Api::logEmail');
