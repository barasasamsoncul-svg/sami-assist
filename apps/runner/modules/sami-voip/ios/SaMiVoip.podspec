Pod::Spec.new do |s|
  s.name = 'SaMiVoip'
  s.version = '1.0.0'
  s.summary = 'SaMi PushKit and CallKit integration.'
  s.description = 'Native iOS PushKit and CallKit bridge for the SaMi mobile application.'
  s.license = { :type => 'Proprietary' }
  s.author = 'SaMi'
  s.homepage = 'https://github.com/barasasamsoncul-svg/sami-assist'
  s.source = { :git => 'https://github.com/barasasamsoncul-svg/sami-assist.git', :branch => 'main' }
  s.platforms = { :ios => '16.4' }
  s.swift_version = '5.9'
  s.static_framework = true
  s.requires_arc = true
  s.source_files = '*.swift'
  s.frameworks = 'AVFAudio', 'CallKit', 'PushKit'
  s.dependency 'ExpoModulesCore'
  s.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES' }
end
