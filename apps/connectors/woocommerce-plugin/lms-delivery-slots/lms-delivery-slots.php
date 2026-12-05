<?php
/**
 * Plugin Name: Delivery slots (logistics platform)
 * Description: Shows the delivery slots of your logistics platform at checkout and saves the shopper's choice on the order, for the store connector to book (PRD STF-5).
 * Version: 0.1.0
 * Requires at least: 6.0
 * Requires PHP: 7.4
 * WC requires at least: 7.0
 * License: Proprietary
 *
 * The plugin only shows the picker and saves what the shopper chose. Orders are booked by the store connector, which
 * receives WooCommerce's "Order updated" webhook; status comes back to the order through the REST API.
 */

if (!defined('ABSPATH')) {
	exit;
}

const LMS_SLOTS_OPTION = 'lms_delivery_slots';
const LMS_SLOT_ID_PATTERN = '/^[0-9a-fA-F-]{36}@\d{4}-\d{2}-\d{2}$/';
const LMS_UUID_PATTERN = '/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/';
const LMS_KEY_PATTERN = '/^pk_[A-Za-z0-9_-]{24}$/';
const LMS_HUB_PATTERN = '/^[A-Za-z0-9._-]{1,40}$/';

/** The saved settings, with defaults. */
function lms_slots_settings() {
	$saved = get_option(LMS_SLOTS_OPTION, array());
	return wp_parse_args(is_array($saved) ? $saved : array(), array('install_url' => '', 'key' => '', 'required' => 'no'));
}

// ---------- settings page (Settings → Delivery slots) ----------

add_action('admin_menu', function () {
	add_options_page('Delivery slots', 'Delivery slots', 'manage_woocommerce', 'lms-delivery-slots', 'lms_slots_settings_page');
});

add_action('admin_init', function () {
	register_setting('lms_delivery_slots', LMS_SLOTS_OPTION, array('sanitize_callback' => 'lms_slots_sanitize'));
});

// options.php checks manage_options by default; shop managers who can open the page must be able to save it too.
add_filter('option_page_capability_lms_delivery_slots', function () {
	return 'manage_woocommerce';
});

function lms_slots_sanitize($input) {
	$out = lms_slots_settings();
	$url = isset($input['install_url']) ? esc_url_raw(trim($input['install_url']), array('https')) : '';
	$out['install_url'] = untrailingslashit($url);
	$key = isset($input['key']) ? trim(sanitize_text_field($input['key'])) : '';
	$out['key'] = preg_match(LMS_KEY_PATTERN, $key) ? $key : '';
	$out['required'] = (isset($input['required']) && $input['required'] === 'yes') ? 'yes' : 'no';
	return $out;
}

function lms_slots_settings_page() {
	if (!current_user_can('manage_woocommerce')) {
		return;
	}
	$s = lms_slots_settings();
	?>
	<div class="wrap">
		<h1>Delivery slots</h1>
		<p>Your logistics operator gives you the address of their platform and the picker key (it starts with <code>pk_</code>). The key is not secret: it only lists slots, and only on your site's address as listed with the operator.</p>
		<form method="post" action="options.php">
			<?php settings_fields('lms_delivery_slots'); ?>
			<table class="form-table" role="presentation">
				<tr>
					<th scope="row"><label for="lms-install-url">Platform address</label></th>
					<td><input id="lms-install-url" class="regular-text" type="url" name="<?php echo esc_attr(LMS_SLOTS_OPTION); ?>[install_url]" value="<?php echo esc_attr($s['install_url']); ?>" placeholder="https://logistics.example.in"></td>
				</tr>
				<tr>
					<th scope="row"><label for="lms-key">Picker key</label></th>
					<td><input id="lms-key" class="regular-text" type="text" name="<?php echo esc_attr(LMS_SLOTS_OPTION); ?>[key]" value="<?php echo esc_attr($s['key']); ?>" placeholder="pk_…"></td>
				</tr>
				<tr>
					<th scope="row">Slot required</th>
					<td><label><input type="checkbox" name="<?php echo esc_attr(LMS_SLOTS_OPTION); ?>[required]" value="yes" <?php checked($s['required'], 'yes'); ?>> Shoppers must choose a delivery slot to place an order</label></td>
				</tr>
			</table>
			<?php submit_button(); ?>
		</form>
	</div>
	<?php
}

// ---------- checkout (the classic checkout; the block checkout is not covered yet) ----------

/** Whether the picker is set up. */
function lms_slots_ready() {
	$s = lms_slots_settings();
	return $s['install_url'] !== '' && $s['key'] !== '';
}

add_action('wp_enqueue_scripts', function () {
	if (!lms_slots_ready() || !function_exists('is_checkout') || !is_checkout()) {
		return;
	}
	$s = lms_slots_settings();
	wp_enqueue_script('lms-slot-picker', $s['install_url'] . '/api/v1/embed/slot-picker.js', array(), null, array('in_footer' => true, 'strategy' => 'async'));
	// Follows the PIN code the order ships to: the shipping one when the shopper ships to a different address, else the
	// billing one. The picker lets go its hold when the PIN code changes, since another hub may serve the new address.
	$follow = <<<'JS'
(function () {
	var last = '';
	function pin() {
		var other = document.getElementById('ship-to-different-address-checkbox');
		var field = document.getElementById(other && other.checked ? 'shipping_postcode' : 'billing_postcode');
		var v = field ? field.value.replace(/\s/g, '') : '';
		return /^[1-9][0-9]{5}$/.test(v) ? v : '';
	}
	document.addEventListener('change', function (e) {
		var id = e.target && e.target.id;
		if (id !== 'billing_postcode' && id !== 'shipping_postcode' && id !== 'ship-to-different-address-checkbox') return;
		var p = document.getElementById('lms-slot-picker');
		var v = pin();
		if (!v || v === last || !p || !p.lmsSlotPicker) return;
		last = v;
		p.lmsSlotPicker.setAddress({ pincode: v });
	});
	document.addEventListener('DOMContentLoaded', function () { last = pin(); });
})();
JS;
	wp_add_inline_script('lms-slot-picker', $follow, 'before');
});

add_action('woocommerce_after_order_notes', function () {
	if (!lms_slots_ready()) {
		return;
	}
	$s = lms_slots_settings();
	// The PIN code the customer saved last time, so a returning shopper sees slots at once; the inline script follows edits.
	$pincode = '';
	if (function_exists('WC') && WC()->customer) {
		$pincode = WC()->customer->get_shipping_postcode() ?: WC()->customer->get_billing_postcode();
		$pincode = preg_match('/^[1-9][0-9]{5}$/', (string) $pincode) ? $pincode : '';
	}
	echo '<div class="lms-delivery-slot"><h3>' . esc_html__('Delivery slot', 'lms-delivery-slots') . '</h3>';
	echo '<div id="lms-slot-picker" data-lms-slot-picker data-key="' . esc_attr($s['key']) . '" data-pincode="' . esc_attr($pincode) . '" data-target="#lms_hold_id" data-slot-target="#lms_slot_id" data-hub-target="#lms_hub_code"></div>';
	echo '<input type="hidden" id="lms_hold_id" name="lms_hold_id" value="">';
	echo '<input type="hidden" id="lms_slot_id" name="lms_slot_id" value="">';
	echo '<input type="hidden" id="lms_hub_code" name="lms_hub_code" value="">';
	echo '</div>';
});

/** The posted value of a field when it matches the pattern, else an empty string. */
function lms_slots_posted($name, $pattern) {
	// WooCommerce checks the checkout's own nonce before these hooks run.
	$value = isset($_POST[$name]) ? sanitize_text_field(wp_unslash($_POST[$name])) : ''; // phpcs:ignore WordPress.Security.NonceVerification.Missing
	return preg_match($pattern, $value) ? $value : '';
}

add_action('woocommerce_checkout_process', function () {
	$s = lms_slots_settings();
	if (lms_slots_ready() && $s['required'] === 'yes' && lms_slots_posted('lms_slot_id', LMS_SLOT_ID_PATTERN) === '') {
		wc_add_notice(__('Choose a delivery slot.', 'lms-delivery-slots'), 'error');
	}
});

add_action('woocommerce_checkout_create_order', function ($order) {
	$slot = lms_slots_posted('lms_slot_id', LMS_SLOT_ID_PATTERN);
	if ($slot === '') {
		return;
	}
	$order->update_meta_data('_lms_slot_id', $slot);
	$hold = lms_slots_posted('lms_hold_id', LMS_UUID_PATTERN);
	if ($hold !== '') {
		$order->update_meta_data('_lms_hold_id', $hold);
	}
	// The slot's hub: the order must ship from it, whatever the shipping method's mapping says.
	$hub = lms_slots_posted('lms_hub_code', LMS_HUB_PATTERN);
	if ($hub !== '') {
		$order->update_meta_data('_lms_hub_code', $hub);
	}
});

// ---------- the order page in the admin ----------

add_action('woocommerce_admin_order_data_after_shipping_address', function ($order) {
	$slot = $order->get_meta('_lms_slot_id');
	$tracking = $order->get_meta('_lms_tracking_url');
	if ($slot) {
		$parts = explode('@', $slot);
		echo '<p><strong>' . esc_html__('Delivery slot day', 'lms-delivery-slots') . ':</strong> ' . esc_html(end($parts)) . '</p>';
	}
	if ($tracking) {
		echo '<p><a href="' . esc_url($tracking) . '" target="_blank" rel="noopener noreferrer">' . esc_html__('Track the delivery', 'lms-delivery-slots') . '</a></p>';
	}
});

// The plugin keeps its data in order meta, which works with WooCommerce's order tables (HPOS) too.
add_action('before_woocommerce_init', function () {
	if (class_exists('\Automattic\WooCommerce\Utilities\FeaturesUtil')) {
		\Automattic\WooCommerce\Utilities\FeaturesUtil::declare_compatibility('custom_order_tables', __FILE__, true);
	}
});
